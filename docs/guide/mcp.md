# Claude and Oxygen

Ask Claude about an event instead of clicking through it: "which courses use control 45?", "is every sheet of the long course on A4?", "what is left to check before we print?" Claude reads Oxygen through MCP, the protocol AI clients use to reach other programs. This page is the detail behind it; how it works inside is in [system/mcp.md](../system/mcp.md).

**So far Claude can read, not change anything.** It reaches the event, its map's facts (scale, bounds, contour interval), controls, courses and their checks, printed maps with their layout, course objects and graphics. It can also look at a printed map as a picture, whole or a part of it larger, so you can ask "does the description cover anything important?" It cannot reach the map drawing itself: no map files, and not what lies at a point of the map either.

## Connect

It works on an Oxygen that asks nobody to sign in: the local stack, `pnpm dev`, a server on your own network. With the Docker stack running:

```bash
claude mcp add --transport http oxygen http://localhost:8080/api/mcp
```

`pnpm dev` serves the API on port 3002: `http://localhost:3002/api/mcp`. Then ask Claude Code in a new session, for example "list the events in Oxygen". Another MCP client takes the same address.

The address answers "MCP is off" with the reason when it is not available: behind a login proxy (such as an instance on Google Cloud) it needs a sign-in of its own that is not built yet, and a venue box does not serve it.

## What Claude sees

What Claude reads is sent to the company that runs the model, like anything else you show it. So two things are held back:

- **People.** Runners, clubs' members, contact details, and the names and addresses of Oxygen's own users are refused unless you start Oxygen with `MCP_LOCAL_PEOPLE=1`.
- **Map data.** The vector map never goes out, whatever the settings. Pictures of printed maps do, at screen resolution, unless you start Oxygen with `MCP_RENDER_MAX_DPI=0`.

Claude has the rights you have. Courses that are hidden from you before the race are hidden from Claude.

## Settings

Set these where you set Oxygen's other environment variables (for Docker, in `.env` beside the compose file or in front of the command):

| | |
|---|---|
| `MCP_LOCAL_PEOPLE=1` | Claude may read about people |
| `MCP_ENABLED=0` | Turns MCP off |
| `MCP_RENDER_MAX_DPI` | The finest picture of a map Claude can get, 300 by default; `0` for no pictures |
| `MCP_ALLOWED_ORIGINS` | Host names of web pages that may call the address. Leave it empty unless you use a web-based MCP client |

Anyone who can open the local Oxygen can also connect a client to it, as they can already open its pages.
