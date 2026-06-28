/**
 * Standalone test harness — NOT part of the bundled runner.
 *
 * Mocks the `NetworkClient` global Suwatte normally injects, intercepting
 * requests and returning our locally-captured HTML fixtures instead. This
 * lets us exercise the real parsing logic in ValirScans.ts without needing
 * the actual Suwatte iOS app.
 */
import * as fs from "fs";
import * as path from "path";

const FIXTURES = path.join(__dirname, "../test-fixtures");

const listingHTML = fs.readFileSync(path.join(FIXTURES, "listing.html"), "utf-8");
const seriesHTML = fs.readFileSync(path.join(FIXTURES, "series.html"), "utf-8");
const chapterHTML = fs.readFileSync(path.join(FIXTURES, "chapter.html"), "utf-8");

// Minimal mock matching the subset of NetworkClient.get() behavior we use.
(global as any).NetworkClient = class {
  async get(url: string, _config?: any) {
    if (url.includes("/series/comic/our-guilds-idol/chapter/")) {
      return { data: chapterHTML, status: 200 };
    }
    if (url.endsWith("/series/comic/our-guilds-idol")) {
      return { data: seriesHTML, status: 200 };
    }
    if (url.endsWith("/series")) {
      return { data: listingHTML, status: 200 };
    }
    throw new Error(`Unmocked URL in test: ${url}`);
  }
};

import { ValirScans } from "../src/runners/valirscans/ValirScans";

async function main() {
  const source = new ValirScans();
  let failures = 0;

  const assert = (cond: boolean, msg: string) => {
    if (!cond) {
      console.error(`✗ FAIL: ${msg}`);
      failures++;
    } else {
      console.log(`✓ ${msg}`);
    }
  };

  // --- Test 1: Directory / listing parse ---
  console.log("\n--- getDirectory ---");
  const dir = await source.getDirectory({ page: 1 } as any);
  assert(dir.results.length > 0, `parsed ${dir.results.length} highlights from listing page`);
  const ourGuildsIdol = dir.results.find((r) => r.id === "comic/our-guilds-idol");
  assert(!!ourGuildsIdol, "found 'Our Guild's Idol' in directory results");
  if (ourGuildsIdol) {
    assert(ourGuildsIdol.title === "Our Guild's Idol", `title decoded correctly: "${ourGuildsIdol.title}"`);
    assert(
      ourGuildsIdol.cover.includes("media.valirscans.org"),
      `cover URL resolved: ${ourGuildsIdol.cover}`
    );
  }

  // --- Test 2: Content details + chapter list ---
  console.log("\n--- getContent ---");
  const content = await source.getContent("comic/our-guilds-idol");
  assert(content.title === "Our Guild's Idol", `title: "${content.title}"`);
  assert(!!content.summary && content.summary.length > 0, "summary populated");
  assert(content.cover.startsWith("http"), `cover is absolute URL: ${content.cover}`);
  assert(!!content.chapters && content.chapters.length > 0, `parsed ${content.chapters?.length} chapters`);

  const ch1 = content.chapters?.find((c) => c.number === 1);
  assert(!!ch1, "found chapter 1 in chapter list");
  if (ch1) {
    assert(ch1.chapterId === "cmqlli8890007h5qqcyv27h6g", `chapter 1 id matches expected: ${ch1.chapterId}`);
    assert(ch1.index === 0, `chapter 1 has index 0 (got ${ch1.index})`);
  }

  // --- Test 3: Chapter page data ---
  console.log("\n--- getChapterData ---");
  const chapterData = await source.getChapterData(
    "comic/our-guilds-idol",
    "cmqlli8890007h5qqcyv27h6g",
    ch1
  );
  assert(!!chapterData.pages, "chapter data has pages array");
  assert(
    (chapterData.pages?.length ?? 0) > 0,
    `parsed ${chapterData.pages?.length} pages`
  );
  const firstPage = chapterData.pages?.[0];
  assert(
    !!firstPage?.url?.includes("media.valirscans.org"),
    `first page URL correct: ${firstPage?.url}`
  );
  assert(
    firstPage?.url?.includes("p-bcaa5a76-8669-442e-ad9b-2755a7dfce5f.webp") ?? false,
    "first page matches expected known UUID from manual capture"
  );

  console.log(`\n${failures === 0 ? "✅ All tests passed" : `❌ ${failures} test(s) failed`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("Test harness crashed:", err);
  process.exit(1);
});
