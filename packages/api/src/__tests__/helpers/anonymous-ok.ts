/** Procedures an anonymous caller may reach, each with its own check. */
export const ANONYMOUS_OK: readonly string[] = [
  // The signed-in user, or null (the login screen's first question).
  "users.me",
  // Decide inside the handler: selecting an event the caller has no grant on answers FORBIDDEN, no event answers NOT_FOUND.
  "event.select",
  "competition.select",
  // Node secret or signed-in user, then a per-entry capability check (journal ingestion).
  "events.push",
  // Check the document through `requireDocument` (map-access rules: a kiosk key or a user).
  "mapImport.review",
  "mapImport.exportCrt",
];
