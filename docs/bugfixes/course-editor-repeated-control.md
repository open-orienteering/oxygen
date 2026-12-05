# The course editor added a control twice, and Remove from course took both

Reported by Marcus, 2026-12-05.

## What happened

After a control was added to a course, the action bar still offered
**Add to ‹course›** for it. A second click added it again, right after
itself, in an ordered course; in a free-order course the control was then
on the course twice. **Remove from ‹course›** on that control then took
every visit, so "add, add again, remove" left none.

## Why

`appendSite` and `insertSite` (`lib/editor/structure-edit.ts`) added a
visit wherever they were asked, and the action bar offered *Add to
‹course›* on every regular control. *Remove from ‹course›* called
`removeSite`, which removes every visit of the site; the sequence list's ✕
(`removeVisit`) was the only way to take one.

## Fix

- `repeatCount` counts the repeats a course setter should never add: in a
  free-order course every visit after a control's first, in an ordered
  course every leg from a control to itself, over every variant.
  `insertSite`, `appendSite`, `moveVisit` and `moveToAlternative` return
  the structure unchanged when their result has more of them than their
  input. A later return in an ordered course (A B A, a butterfly-style
  loop) stays allowed.
- `applyStructure` writes nothing for an edit that changes nothing; for an
  add or a move it shows *Not done: the control would come twice in a row,
  or twice in a free-order course*.
- The action bar leaves out *Add to ‹course›* where appending would repeat
  the control.
- *Remove from ‹course›* takes one visit (`removeOneVisit`): the row picked
  in the sequence list, else the control's last visit on the displayed
  path.

Spec: `docs/course-editor.md` §4 "No repeated control". Tests:
`structure-edit.test.ts` ("no repeated control"), `action-bar.test.ts`,
and the E2E `course-editor.spec.ts` "an ordered course: never the same
control twice in a row …" and the free-order test.

## Not covered

Removing the control between two visits (A B A → A A, also by removing
an alternative, toggling a loop or changing the start / finish) and
switching an ordered course with a return to free order are not refused;
the course then holds a repeat, and every other edit still works on it.
The legacy Courses page's free-text control list (`31;31;32`) is not
checked, and the server has no rule either: both stay as they were.

**Delete control** (Delete key) deletes the site, so every visit of it
goes, as before.
