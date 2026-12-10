import { DatabaseSync } from "node:sqlite";
import { comparable } from "./catalog-matching.mjs";

export const snapshotSearchCount = 3000;
export const snapshotSearchesPerSecond = 50;

export function snapshotQueries(database, snapshot, supplementQueries = []) {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    const metadata = db
      .prepare("SELECT archive_sha256 FROM catalog_metadata")
      .get();
    if (
      !snapshot?.archiveSha256 ||
      metadata?.archive_sha256 !== snapshot.archiveSha256
    )
      throw Error("The workload database does not match the served snapshot.");
    const at = db.prepare(
      "SELECT title, artist FROM recordings WHERE id >= ? ORDER BY id LIMIT 1",
    );
    const { last } = db.prepare("SELECT max(id) AS last FROM recordings").get();
    const queries = new Set([
      ...supplementQueries.filter(
        (query) => query.length >= 2 && query.length <= 100,
      ),
      "la",
      "los",
      "el",
      "the",
      "love",
      "amor",
      "de",
      "rock",
    ]);
    // Sample across the snapshot in a repeatable order that varies title and artist queries.
    for (
      let index = 1;
      queries.size < snapshotSearchCount && index <= 25000;
      index++
    ) {
      const id = 1 + Math.floor(((index * 0.6180339887498949) % 1) * last);
      const row = at.get(id);
      if (!row) break;
      const title = comparable(row.title);
      const artist = comparable(row.artist);
      let query =
        index % 4 === 0
          ? artist
          : index % 4 === 1
            ? title
            : `${title} ${artist}`;
      if (index % 4 === 3 && /\p{L}{5}$/u.test(query))
        query = query.slice(0, -2);
      if (query.length >= 2 && query.length <= 100) queries.add(query);
    }
    return validateSnapshotQueries([...queries]);
  } finally {
    db.close();
  }
}

export function validateSnapshotQueries(queries) {
  if (
    !Array.isArray(queries) ||
    queries.length !== snapshotSearchCount ||
    queries.some(
      (query) =>
        typeof query !== "string" ||
        query.length < 2 ||
        query.length > 100 ||
        comparable(query) !== query,
    ) ||
    new Set(queries).size !== snapshotSearchCount
  )
    throw Error("Expected 3,000 distinct normalized snapshot queries.");
  return queries;
}
