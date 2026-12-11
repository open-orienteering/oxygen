import type { AuthUser } from "./auth.js";
import type { Capability } from "@oxygen/shared";
import {
  ALL_CAPABILITIES,
  SYSTEM_GROUP_IDS,
  isCapability,
} from "@oxygen/shared";
import type { PrismaClient, Prisma } from "./generated/prisma/client.js";
import { DEFAULT_EVENT_TIME_ZONE, dateInZone } from "@oxygen/shared";

export { ALL_CAPABILITIES, SYSTEM_GROUP_IDS };

export type { Capability };

export function parseCapabilities(json: unknown): Capability[] {
  if (!Array.isArray(json)) return [];
  return json.filter(isCapability);
}

/**
 * What the release rules need to know about an event row: its calendar date
 * (`@db.Date`, stored as UTC midnight), the venue's IANA zone, and whether it
 * is a Test Lab throwaway.
 */
export interface EventReleaseRef {
  date: Date;
  timeZone?: string | null;
  isTestEvent?: boolean | null;
}

/** `events.date` as a YYYYMMDD integer. A `@db.Date` is UTC midnight, so read it with the UTC getters. */
export function eventDayKey(date: Date): number {
  return date.getUTCFullYear() * 10000 + (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
}

/** Today at the venue (the event's own time zone), as a YYYYMMDD integer. */
export function todayAtEvent(event: Pick<EventReleaseRef, "timeZone">, nowMs: number = Date.now()): number {
  try {
    return dateInZone(nowMs, event.timeZone || DEFAULT_EVENT_TIME_ZONE);
  } catch {
    // A legacy row with a zone this runtime does not know: the default zone.
    return dateInZone(nowMs, DEFAULT_EVENT_TIME_ZONE);
  }
}

/** Stands in for a missing event row: never past, so nothing is released. */
export const NEVER_RELEASED_DATE = new Date(Date.UTC(9999, 11, 31));

/**
 * Whether the event's date has passed at the venue: from midnight after the
 * event date, in the event's time zone.
 */
export function eventDatePassed(event: EventReleaseRef, nowMs: number = Date.now()): boolean {
  return todayAtEvent(event, nowMs) > eventDayKey(event.date);
}

/**
 * Completed for the "post-race" view rule: the date has passed at the venue,
 * or a runner has finished. Opens `COMPLETION_CAPABILITIES` (results and
 * event view) — never course data, see `coursesReleased`.
 */
export function isEventCompleted(
  event: EventReleaseRef,
  finishedCount: number,
  nowMs: number = Date.now(),
): boolean {
  return eventDatePassed(event, nowMs) || finishedCount > 0;
}

/**
 * The course embargo. Course layout (controls, courses, course maps, the
 * event's map) is released from midnight after the event date in the event's
 * time zone: from then every signed-in user gets `courses.view`. Before that
 * only an explicit per-event grant gives `courses.*` — not a finisher, not an
 * instance admin. Later this is where "published to Livelox" will release.
 */
export function coursesReleased(event: EventReleaseRef, nowMs: number = Date.now()): boolean {
  return eventDatePassed(event, nowMs);
}

/**
 * Whether an instance admin holds the course capabilities without a grant:
 * once released, at once on a Test Lab event (synthetic data — but it is not
 * opened to every user before its date), and on a venue box
 * (`NODE_ROLE=venue`: the box is the organiser's machine at the arena, and
 * the event's grants do not travel with a checkout).
 */
export function adminCoursesOpen(event: EventReleaseRef, nowMs: number = Date.now()): boolean {
  return Boolean(event.isTestEvent) || process.env.NODE_ROLE === "venue" || coursesReleased(event, nowMs);
}

/**
 * The instant (epoch ms) the courses are released: midnight after the event
 * date in the event's time zone. Found by bisection over the span every real
 * zone offset (UTC−12 to UTC+14) falls in, to the millisecond.
 */
export function courseReleaseInstant(event: Pick<EventReleaseRef, "date" | "timeZone">): number {
  const key = eventDayKey(event.date);
  const nextUtcMidnight = Date.UTC(event.date.getUTCFullYear(), event.date.getUTCMonth(), event.date.getUTCDate() + 1);
  let lo = nextUtcMidnight - 15 * 3_600_000; // still the event date everywhere
  let hi = nextUtcMidnight + 13 * 3_600_000; // the next day everywhere
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (todayAtEvent(event, mid) > key) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** The first day courses are open (the day after the event date), YYYY-MM-DD. */
export function courseReleaseDate(event: Pick<EventReleaseRef, "date">): string {
  const d = new Date(Date.UTC(event.date.getUTCFullYear(), event.date.getUTCMonth(), event.date.getUTCDate() + 1));
  return d.toISOString().slice(0, 10);
}

/** `events.date` as YYYY-MM-DD (UTC getters: the column is UTC midnight). */
export function eventDateString(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** The capabilities that reveal course layout; embargoed until `coursesReleased`. */
export const COURSE_CAPABILITIES = [
  "courses.view",
  "courses.edit",
  "courses.review",
] as const satisfies readonly Capability[];

const COURSE_CAPABILITY_SET: ReadonlySet<Capability> = new Set(COURSE_CAPABILITIES);

export function isCourseCapability(cap: Capability): boolean {
  return COURSE_CAPABILITY_SET.has(cap);
}

/**
 * A request's capabilities on one event.
 *
 * - AUTH_MODE=off: everything (trusted LAN, unchanged).
 * - Explicit grants (event_permissions rows, direct or through a club group)
 *   always count, course capabilities included.
 * - Implicit access — instance admin (everything) and the post-race rule
 *   (`COMPLETION_CAPABILITIES` once completed, `courses.view` once released) —
 *   never includes a course capability before `coursesReleased`.
 */
export function effectiveCapabilities(args: {
  user: AuthUser | null;
  grants: Capability[][];
  eventCompleted: boolean;
  coursesReleased: boolean;
  /** `adminCoursesOpen`; defaults to `coursesReleased`. */
  adminCoursesOpen?: boolean;
  authEnabled: boolean;
}): Set<Capability> {
  if (!args.authEnabled) return new Set(ALL_CAPABILITIES);
  if (!args.user) return new Set();

  const caps = new Set<Capability>();
  if (args.user.isAdmin) {
    const open = args.adminCoursesOpen ?? args.coursesReleased;
    for (const c of ALL_CAPABILITIES) {
      if (open || !isCourseCapability(c)) caps.add(c);
    }
  }
  if (args.eventCompleted) {
    for (const c of COMPLETION_CAPABILITIES) caps.add(c);
  }
  if (args.coursesReleased) caps.add("courses.view");
  for (const group of args.grants) {
    for (const c of group) caps.add(c);
  }
  return caps;
}

/**
 * What a completed event grants every signed-in user. Course view is not
 * here: it waits for `coursesReleased` (the day after the race), so a first
 * finisher does not open the courses to everyone mid-race.
 */
export const COMPLETION_CAPABILITIES = [
  "event.view",
  "results.view",
] as const satisfies readonly Capability[];

/**
 * Whether `countFinishedRunners` can affect the capability set at all.
 * It only feeds `isEventCompleted`, which only adds
 * `COMPLETION_CAPABILITIES` — so when the date already completes the
 * event, the user is an instance admin, or the grants already carry both,
 * the count is a wasted query on every authenticated request.
 */
export function finishedCountMatters(
  grants: Capability[][],
  event: EventReleaseRef,
  isAdmin = false,
  nowMs: number = Date.now(),
): boolean {
  if (isAdmin) return false;
  if (isEventCompleted(event, 0, nowMs)) return false;
  const granted = new Set<Capability>();
  for (const group of grants) for (const c of group) granted.add(c);
  return !COMPLETION_CAPABILITIES.every((c) => granted.has(c));
}

const FINISHED_STATUSES = [
  "ok",
  "missing_punch",
  "dnf",
  "dq",
  "over_max_time",
] as const;

export async function countFinishedRunners(
  db: PrismaClient | Prisma.TransactionClient,
  eventId: bigint,
): Promise<number> {
  return db.runner.count({
    where: {
      eventId,
      removed: false,
      OR: [
        { finishTime: { not: 0 } },
        { status: { in: [...FINISHED_STATUSES] } },
      ],
    },
  });
}

export async function loadGrantCapabilities(
  db: PrismaClient | Prisma.TransactionClient,
  eventId: bigint,
  userId: string,
): Promise<Capability[][]> {
  const rows = await db.eventPermission.findMany({
    where: {
      eventId,
      OR: [
        { userId },
        // Club-group grants apply to the group's current members —
        // resolved live, so membership edits take effect immediately.
        { clubGroup: { members: { some: { userId } } } },
      ],
    },
    include: { group: { select: { capabilities: true } } },
  });
  return rows.map((row) => parseCapabilities(row.group.capabilities));
}

/** The event columns `resolveEventCapabilities` needs; select these when loading a row for it. */
export const EVENT_RELEASE_SELECT = { date: true, timeZone: true, isTestEvent: true } as const;

export async function resolveEventCapabilities(args: {
  db: PrismaClient | Prisma.TransactionClient;
  eventId: bigint;
  event: EventReleaseRef;
  user: AuthUser | null;
  authEnabled: boolean;
}): Promise<Set<Capability>> {
  if (!args.authEnabled) return new Set(ALL_CAPABILITIES);
  if (!args.user) return new Set();

  const nowMs = Date.now();
  const released = coursesReleased(args.event, nowMs);
  const adminOpen = adminCoursesOpen(args.event, nowMs);
  // Admins skip the grant lookup only once the courses are open to them:
  // before that, only an explicit grant gives them the course capabilities.
  if (args.user.isAdmin && adminOpen) return new Set(ALL_CAPABILITIES);

  const grants = await loadGrantCapabilities(args.db, args.eventId, args.user.id);
  // Only count finished runners when the answer can still swing the
  // capability set; on most requests it cannot (see finishedCountMatters).
  const finishedCount = finishedCountMatters(grants, args.event, args.user.isAdmin, nowMs)
    ? await countFinishedRunners(args.db, args.eventId)
    : 0;
  return effectiveCapabilities({
    user: args.user,
    grants,
    eventCompleted: isEventCompleted(args.event, finishedCount, nowMs),
    coursesReleased: released,
    adminCoursesOpen: adminOpen,
    authEnabled: true,
  });
}

export async function grantSystemGroup(
  db: PrismaClient | Prisma.TransactionClient,
  args: {
    eventId: bigint;
    userId: string;
    groupId: string;
    grantedBy?: string | null;
  },
): Promise<void> {
  await db.eventPermission.upsert({
    where: {
      eventId_userId_groupId: {
        eventId: args.eventId,
        userId: args.userId,
        groupId: args.groupId,
      },
    },
    create: {
      eventId: args.eventId,
      userId: args.userId,
      groupId: args.groupId,
      grantedBy: args.grantedBy ?? null,
    },
    update: {},
  });
}
