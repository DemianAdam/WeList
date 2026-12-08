import { query } from "../_generated/server";
import {
  boothRequestsArgs,
  leaderboardArgs,
  leaderboardPageArgs,
} from "./validators";
import {
  boothRequests as boothRequestsHandler,
  leaderboard as leaderboardHandler,
  leaderboardPage as leaderboardPageHandler,
} from "./model";
export const leaderboard = query({
  args: leaderboardArgs,
  handler: leaderboardHandler,
});
export const leaderboardPage = query({
  args: leaderboardPageArgs,
  handler: leaderboardPageHandler,
});
export const boothRequests = query({
  args: boothRequestsArgs,
  handler: boothRequestsHandler,
});
