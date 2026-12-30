# Claude and Oxygen

Ask Claude about an event instead of clicking through it: "which courses use control 45?", "is every sheet of the long course on A4?", "what is left to check before we print?" Claude reads Oxygen through MCP, the protocol AI clients use to reach other programs. This page is the detail behind it; how it works inside is in [system/mcp.md](../system/mcp.md).

Or let it do the work: "add these nine controls and make a course of them", "rename the courses after the classes", "move the number of control 45 off the cliff".

**What Claude can read.** The event, its map's facts (scale, bounds, contour interval), controls, courses and their checks, printed maps with their layout, course objects and graphics. With `MCP_LOCAL_PEOPLE=1` also the runners, start list and results. It can also look at a printed map as a picture, whole or a part of it larger, so you can ask "does the description cover anything important?" It cannot reach the map drawing itself: no map files, and not what lies at a point of the map either.

**What Claude can change.** Controls and courses: create, move, describe and check controls, build and change courses with their variations, move numbers, set the event's overprint sizes, delete a course or a control and bring it back. Also printed maps: make them for every course, set paper, scale, frame and the control description, put texts, lines and images on the page or on the map, make a picture fill the map frame, share page objects between maps, copy a course with its maps and everything on them, load and save the club's templates, make the setter maps. It can add images from your disk, import a course file (IOF XML, Purple Pen, OCAD) and give you the address of the maps as a PDF. And the entries: make the classes from your club's presets, give them courses and fees, enter and change runners, draw the start times. On the race day: look into a missing punch, add one by hand, save the result, set a finish time, take over what a unit had in its memory. It cannot program a unit or read a card, which needs the hardware.

## Connect

**An Oxygen you sign in to** (such as your club's, on the web) works with claude.ai, Claude's desktop and phone apps and Claude Code, when whoever runs it has turned it on ([ops/mcp.md](../ops/mcp.md)). Settings → Connected apps shows the address.

1. In Claude: Settings → Connectors → Add custom connector. Paste the address.
2. Your browser opens a page of Oxygen. It says who asks and where the approval goes. Go on only if it is you who has just begun.
3. Tick what Claude may do: ordinary edits, pictures of maps, and, if you want, people's data and dangerous steps. Choose all your events or only some.
4. Approve. Claude now has the connector in every app where you use the same account.

An approval holds for 30 days; then Claude asks you to sign in again. Under **Settings → Connected apps** you see what each connection may do and what it did, change it, or end it.

**An Oxygen that asks nobody to sign in** needs no approval: the local stack, `pnpm dev`, a server on your own network. With the Docker stack running:

```bash
claude mcp add --transport http oxygen http://localhost:8080/api/mcp
```

`pnpm dev` serves the API on port 3002: `http://localhost:3002/api/mcp`. Then ask Claude Code in a new session, for example "list the events in Oxygen". Another MCP client takes the same address.

The address answers "MCP is off" with the reason when it is not available. A venue box does not serve it.

## How edits work

- **An edit is saved at once**, as if you had made it in Oxygen, under your name. An open Oxygen page shows it within a few seconds; what you are dragging or typing there is left alone. If you were changing the same thing, Oxygen keeps the edit that was saved first and says so. You can change an edit back there; Undo in the course editor covers only what you did in that editor.
- **Nobody's work is overwritten unseen.** Claude has to say which version of a course or control it changes. If somebody changed it in the meantime, the edit is refused and Claude has to read it again. Changing several courses at once, and settings of the whole event, have no such check.
- **Several edits go in one step.** They run in order. If one fails the rest are not run, and Claude is told which are done.
- **Deleting asks first.** Before Claude deletes a course or a control, Oxygen shows what goes with it (which classes, which courses) and gives a code that holds for five minutes. Claude tells you, and deletes only with the code. On the event's date every edit goes this way, though there Oxygen only checks the edits and Claude tells you what they are. While the event is checked out to a venue box, Claude cannot change its courses and controls, just as the app cannot.
- **Where you sign in, you approve it in Oxygen.** Then Claude gives you an address instead of only asking. The page shows exactly what will be done: read it, press Approve, and tell Claude to go on. It is done once, within a quarter of an hour. This is for deletions, for what goes to Eventor and LiveResults, and for administration; ordinary edits on the event's date are still confirmed in Claude.
- **You can go back.** Oxygen makes a restore point by itself before Claude's first edit in a while, before many edits at once and before anything is deleted. Ask Claude to go back: "undo everything you did since the restore point". You can also ask for one: "make a restore point called Before Sunday". It holds the controls, courses, printed maps, objects and images as they are then. Going back shows first what it changes, never touches entries, start times, results or the marks and notes of who checked the controls, and saves the state before it, so you can take that back too. It is not possible any more once cards have been read or the map replaced. The points are also on the Event page, where you can go back without Claude ([platform.md](platform.md#restore-points)). Oxygen keeps the 20 newest points of an event for 30 days.
- **Everything is written down.** Oxygen keeps a log of what Claude ran, for 180 days, in the database table `mcp_calls`.

- **Files go beside the conversation.** To add an image or import courses, name the file: "put the images in ~/advent on the map, one per control". Claude gets an address from Oxygen and sends the file there with `curl`, so this needs a client with a shell, such as Claude Code. A course import shows first what it would add, change and, if you asked for it, remove. A PDF is an address you open yourself: Claude is told not to fetch it, because it holds the map.

Claude asks before it uses a tool, unless you have allowed it. The question begins with one sentence on what it is about to do. `oxygen_write` changes things, and `oxygen_file` only makes room for files and gives addresses: allow it for good when you trust the task. `oxygen_danger` deletes; Claude Code asks about it every time, and on an Oxygen without a sign-in that question is your real protection, so read it before you say yes. The others only read.

## What Claude sees

What Claude reads is sent to the company that runs the model, like anything else you show it. So two things are held back:

- **People.** Runners, clubs' members, contact details, and the names and addresses of Oxygen's own users are refused unless you ticked "Personal data" for the connection, or, where nobody signs in, started Oxygen with `MCP_LOCAL_PEOPLE=1`.
- **Map data.** The vector map never goes out, whatever the settings. Pictures of printed maps do, at screen resolution, unless you start Oxygen with `MCP_RENDER_MAX_DPI=0`.

Claude has the rights you have. Courses that are hidden from you before the race are hidden from Claude.

## Entries and the draw

"Make the classes of our usual setup, give them the courses with the same names, and draw the start from 10:00 with clubmates apart." For anything about runners Claude needs people's data (see above).

A draw is made first and shown to you, then saved exactly as shown, after your yes. If a runner is entered in between, Claude has to draw again. Late entries go after the class's last start, without moving the others. Deleting a runner or a class asks first; so does changing the club's class presets, which every event uses.

## At the race

"Why does runner 214 have a missing punch?" "The unit at 45 was dead for ten minutes. Who lost a punch there, and what did the others beside them have?" "Add 45 at 10:32 for card 8123456 and save the result."

On the event's date every edit is asked about first, also the small ones. A result that somebody set by hand, and a disqualification, stay whatever a read-out says. The sets of control units belong to the club and not to an event, so changing them always asks.

## Eventor, live results and radio controls

"Import our autumn event from Eventor." "Bring the entries up to date, and tell me who has withdrawn before you change anything." "Send the start list." "Switch live results on, not listed publicly." "Is the radio at 45 sending?"

Whatever sends or fetches something for good is shown to you first, and done after your yes. Looking something up in Eventor, or asking what a sync would do, is done at once when you let Claude use the tool. A sync shows whom it would withdraw, and withdraws nobody else; an upload says how many runners it holds and whether it goes to the real Eventor. The keys to Eventor and other services are typed in under Settings: do not paste them to Claude, there is nowhere it could put them.

## Maps

"Here is the new map file: use it in this event." "Put it in the club's library as well, and tell me when the import is done." "Which maps in the library have no confirmed contour interval?" "Which controls are still out in the forest?"

Another map under the courses is asked about first, as is every change in the club's library, which all events share. Claude does not see the map as anything but a picture, so corrections of the map and the review of its symbols are done in the app.

## Events, rights and users

"Make an event for the spring training on 12 April, first start 18:00." "Give Anna the course setter's role in it." "Who can see the courses before the race?" "Delete the test events from last week."

Giving and taking a role asks first, and so does everything about Oxygen's users. So does changing the event's date, because the courses open to everyone the day after it. Deleting an event shows what it holds. Oxygen does not send a mail to someone you let in: tell them yourself.

## Settings

An administrator chooses under Settings → Connected apps who may connect, and can pause all connections. The rest is set where you set Oxygen's other environment variables (for Docker, in `.env` beside the compose file or in front of the command):

| | |
|---|---|
| `MCP_WRITES=off` | Claude can read but not change anything |
| `MCP_LOCAL_PEOPLE=1` | Claude may read about people |
| `MCP_LOG_DAYS` | How many days the log is kept, 180 by default |
| `MCP_ENABLED=0` | Turns MCP off |
| `MCP_RENDER_MAX_DPI` | The finest picture of a map Claude can get, 300 by default; `0` for no pictures |
| `MCP_ALLOWED_ORIGINS` | Host names of web pages that may call the address. Leave it empty unless you use a web-based MCP client |

Anyone who can open an Oxygen without a sign-in can also connect a client to it, as they can already open its pages.
