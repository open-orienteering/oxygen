/**
 * The HTTP routes beside `/trpc`, and what serves each over MCP
 * (docs/system/mcp.md §1.4). MCP calls none of them. A procedure says for itself
 * whether Claude gets it; a route has no place to, so it does here, and a test
 * fails for one that does not.
 */
export type RestRoute = { servedBy: string } | { hidden: string };

const VECTORS = { hidden: "Map content as vectors stays in Oxygen; oxygen_render gives a picture." };
const APP_PICTURE = { hidden: "A picture for the web app's own pages." };
const MAP_UPLOAD = { servedBy: "oxygen_file, with a place for a map file" };
const WHOLE_EVENT = { hidden: "The whole event as a file, people and map included. Restore points take its place." };

export const REST_ROUTES: Readonly<Record<string, RestRoute>> = {
  "/health": { hidden: "For the platform that runs Oxygen." },
  "/ready": { hidden: "For the platform that runs Oxygen." },
  "/api/version": { servedBy: "oxygen_events, with instance.version" },
  "/api/backup/event": WHOLE_EVENT,
  "/api/backup/competition": WHOLE_EVENT,
  "/api/export/course-data": { hidden: "A file for another program, which the user takes from the Courses page." },
  "/api/maps/:nameId/maps.pdf": { servedBy: "oxygen_file, with its address for the user" },
  "/api/maps/:nameId/render.png": { servedBy: "oxygen_render" },
  "/api/maps/:nameId/descriptions.pdf": { hidden: "A PDF to print, from the web app; oxygen_render shows the description on the map." },
  "/api/maps/:nameId/print-job": VECTORS,
  "/api/maps/:nameId/patch": VECTORS,
  "/api/map-documents/:hash": VECTORS,
  "/api/map-documents/:hash/height.bin": { hidden: "Height data for the web app's own 3D view." },
  "/api/map-documents/:hash/thumbnail.png": APP_PICTURE,
  "/api/map-documents/:hash/symbols/:file": APP_PICTURE,
  "/api/map-documents/:hash/colour-order/:file": APP_PICTURE,
  "/api/library/:libraryId/:version/:file": APP_PICTURE,
  "/api/map-sources/:hash": { hidden: "The map file itself, which does not leave through MCP." },
  "/api/map-uploads": MAP_UPLOAD,
  "/api/map-uploads/:id/chunks/:n": MAP_UPLOAD,
  "/api/map-uploads/:id/finalise": MAP_UPLOAD,
  "/api/maps/:nameId/graphics/:id": APP_PICTURE,
  "/api/maps/:nameId/graphics/:id/print.png": APP_PICTURE,
  "/api/maps/:nameId/graphics/:id/thumb.png": APP_PICTURE,
  "/api/club/graphics/:id/thumb.png": APP_PICTURE,
  "/api/club-logo/:eventorId": APP_PICTURE,
};
