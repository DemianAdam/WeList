import { usePaginatedQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { Booth } from "../features/Booth";
import { Guest } from "../features/Guest";
import { useData } from "./context";
import { toTrack } from "./convex";

export function CloudGuest() {
  const { event } = useData();
  const ranking = usePaginatedQuery(
    api.requests.queries.leaderboardPage,
    event?.live ? { eventId: event.id as Id<"events"> } : "skip",
    { initialNumItems: 50 },
  );
  return (
    <Guest ranking={{ ...ranking, tracks: ranking.results.map(toTrack) }} />
  );
}

export function CloudBooth() {
  const { admin, event } = useData();
  const eventId = admin && event ? (event.id as Id<"events">) : null;
  const active = usePaginatedQuery(
    api.requests.queries.boothRequests,
    eventId ? { eventId, archived: false } : "skip",
    { initialNumItems: 50 },
  );
  const archived = usePaginatedQuery(
    api.requests.queries.boothRequests,
    eventId ? { eventId, archived: true } : "skip",
    { initialNumItems: 25 },
  );
  return (
    <Booth
      activePage={{ ...active, tracks: active.results.map(toTrack) }}
      archivedPage={{ ...archived, tracks: archived.results.map(toTrack) }}
    />
  );
}
