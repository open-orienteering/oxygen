# A GPS route could be deleted from another event

**Found:** 2026-12-23, while the track operations were described for MCP clients.

## What happened

`tracks.deleteRoute` checked that the caller may manage the event the page is in, and then deleted the route by its number alone. Route numbers count over the whole instance, so an event admin of one event could delete a runner's route of any other by sending its number. The Tracks page only sends numbers of its own event.

## The fix

The delete is by number and event. A number the event does not have is `NOT_FOUND`; before it was an unexplained error.

## Test

`tracks.test.ts`.
