import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { initial } from "../../src/domain";

test("MusicBrainz covers render from archive hosts and fall back on a missing image", async ({
  page,
}) => {
  const group = "48140466-cff6-3222-bd55-63c27e43190d";
  const cover = "https://example.ca.archive.org/cover.png";
  const missing = "https://coverartarchive.org/release-group/missing/front-250";
  const imagePolicy = readFileSync("public/_headers", "utf8").match(
    /img-src [^;]+/,
  )?.[0];
  if (!imagePolicy) throw Error("Hosted image policy is missing");
  expect(imagePolicy.split(" ")).toEqual(
    expect.arrayContaining([
      "https://coverartarchive.org",
      "https://archive.org",
      "https://*.archive.org",
    ]),
  );
  const state = structuredClone(initial);
  state.events[0].tracks = state.events[0].tracks.map((track, index) => ({
    ...track,
    provider: "musicbrainz",
    url: `https://musicbrainz.org/recording/${group}`,
    artwork: index === 0 ? cover : index === 1 ? missing : undefined,
  }));
  await page.addInitScript((fixture) => {
    localStorage.setItem("welist-demo-v2", JSON.stringify(fixture));
  }, state);
  await page.route(
    (url) => url.hostname === "localhost" && url.pathname === "/",
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          "content-security-policy": imagePolicy,
        },
      });
    },
  );
  await page.route(missing, (route) => route.fulfill({ status: 404 }));
  await page.route(cover, (route) =>
    route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ioAAAAASUVORK5CYII=",
        "base64",
      ),
    }),
  );
  await page.goto("/");
  const hit = page
    .locator("article.track")
    .filter({ hasText: "Blinding Lights" });
  const miss = page.locator("article.track").filter({ hasText: "Levitating" });
  await hit.scrollIntoViewIfNeeded();
  await expect(hit.getByRole("link", { name: "MusicBrainz" })).toBeVisible();
  await expect
    .poll(() =>
      hit
        .locator("img")
        .evaluate((img) => (img as HTMLImageElement).naturalWidth),
    )
    .toBe(1);
  await miss.scrollIntoViewIfNeeded();
  await expect(miss.locator("img")).toHaveAttribute("hidden", "");
  await expect(miss.getByText("♫")).toBeVisible();
});
