# Courses opened to every user on the first finish, and to instance admins before the race

**Added:** 2026-11-29

## What happened

For an event nobody had shared, the post-race rule (`isEventCompleted` in
`packages/api/src/permissions.ts`) gave every signed-in user `event.view`,
`results.view` **and `courses.view`** as soon as the event counted as
completed. An event counted as completed when its date was before today **or
when one runner had a finish time or a finished status**. So the first
finisher on race day opened the course maps, the control coordinates and the
map to every invited user while others were still out or had not started. A Test
Lab run with synthetic finishes did the same.

Instance admins also got every capability on every event at any time, course
data included, without any grant. And "today" was the server's local date,
which on Cloud Run is UTC, not the venue's date.

Three paths revealed layout behind gates other than `courses.*`:

- `course.downloadMap` and `/api/map-sources/:hash` needed only `event.manage`, but the OCAD source can carry the course setting.
- `/api/backup/*` needed only `event.manage`, but the dump holds courses and controls.
- The GPS waypoint reads `tracks.getRoutePreview`, `getClassRoutes` and `routeByRunner` were on `event.view`, which opens on the first finish. A route traces the controls.

## Decision

Marcus (2026-11-29): courses must not be available to anyone before the day
after the race unless granted explicitly, not even to instance admins. Later
the release will be tied to publishing to Livelox. Course names, classes,
runners, entries, start lists and results may stay visible as before. A
kiosk key counts as an explicit grant, so the kiosk keeps showing the
course map after readout.

## Fix

- `coursesReleased(event)` is the single rule: from midnight after `events.date` in `events.time_zone`. `adminCoursesOpen` also opens the courses to instance admins on a Test Lab event and on a venue box (`NODE_ROLE=venue`), where the event's grants do not travel.
- `effectiveCapabilities` keeps explicit grants as they are. It strips `courses.view`, `courses.edit` and `courses.review` from the implicit sources (instance admin, post-race rule) until release, and adds `courses.view` for every signed-in user from then on.
- `COMPLETION_CAPABILITIES` is now only `event.view` and `results.view`.
- `isEventCompleted` and the release both use the venue's date.
- All callers pass the event row (date, zone, Test Lab flag): `capabilitiesForEventRow`, `assertRestAccess`, the map-document, map-source and upload routes, map import, `event.list` and `event.select`. The venue forwarder no longer short-cuts instance admins to every capability.
- The three side paths now also need `courses.view`.
- Ways to open the embargo without a grant are closed: `getKioskKey` and `regenerateKioskKey` need `courses.view`. A time-zone change that would release at once needs it too, and so does marking a test event that already has courses or controls.
- New `course.summaries` (on `event.view`) gives names, lengths and control counts to the Classes page and the class course picker.
- New `permission.courseRelease` and `permission.grantSelfCourseSetter` drive the web's `CoursesEmbargoPane`. Map panels show a notice instead of firing refused queries.

See [system/authentication.md](../system/authentication.md#course-release).

## Notes

- Course edits that an instance admin queued offline before this change fail with FORBIDDEN until they grant themselves Course setter.
- A React Query cache persisted on a device before the change can still hold course data that device had already loaded.
