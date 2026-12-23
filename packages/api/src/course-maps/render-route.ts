/** `GET /api/maps/:nameId/render.png` (docs/course-print.md §8.8). The MCP tool `oxygen_render` answers the same bytes. */
import type { FastifyInstance } from "fastify";
import { prisma } from "../db.js";
import { assertRestAccess } from "../restGuard.js";
import type { renderCoursePagesInWorker } from "./print-worker-host.js";
import { parseRenderQuery, RenderInputError } from "./render-limits.js";
import { PicturesOffError, RenderBusyError, renderSheetPicture } from "./render-picture.js";

export function registerRenderRoute(server: FastifyInstance, options: { renderCoursePages?: typeof renderCoursePagesInWorker } = {}): void {
  server.get<{
    Params: { nameId: string };
    Querystring: Record<string, string | undefined>;
  }>("/api/maps/:nameId/render.png", async (req, reply) => {
    const { nameId } = req.params;
    if (!(await assertRestAccess(req, reply, { nameId, cap: "courses.view" }))) {
      return;
    }
    try {
      const picture = await renderSheetPicture(prisma(), nameId, parseRenderQuery(req.query), options);
      return reply
        .header("Content-Type", "image/png")
        .header("Cache-Control", "no-store")
        .header("X-Render-Dpi", String(picture.dpi))
        .send(Buffer.from(picture.png));
    } catch (error) {
      if (error instanceof RenderBusyError) {
        return reply.code(429).header("Retry-After", String(error.retryAfterS)).send({ error: error.message });
      }
      if (error instanceof PicturesOffError) return reply.code(404).send({ error: error.message });
      if (error instanceof RenderInputError) return reply.code(400).send({ error: error.message });
      req.log.error(error);
      return reply.code(500).send({ error: "Could not draw the map" });
    }
  });
}
