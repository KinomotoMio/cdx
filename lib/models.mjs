// Discover the models currently advertised by Codex's app-server.
import { connection } from "./connection.mjs";

/** Return every model in the app-server catalog, following pagination. */
export async function listModels({ includeHidden = false, modelProvider, limit = 100 } = {}) {
  if (!Number.isInteger(limit) || limit < 1) throw new Error("model page limit must be a positive integer");
  const conn = await connection();
  const models = [];
  let cursor = null;
  for (;;) {
    const page = await conn.request("model/list", {
      cursor,
      includeHidden,
      limit,
      modelProvider: modelProvider ?? null,
    });
    if (!page || !Array.isArray(page.data)) throw new Error("model/list returned an invalid response");
    models.push(...page.data);
    if (!page.nextCursor) return models;
    if (page.nextCursor === cursor) throw new Error("model/list returned a repeated pagination cursor");
    cursor = page.nextCursor;
  }
}
