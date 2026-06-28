import {
  ContentSource,
  RunnerInfo,
  SourceConfig,
  DirectoryRequest,
  DirectoryConfig,
  PagedResult,
  Highlight,
  Content,
  Chapter,
  ChapterData,
  ContentType,
  PublicationStatus,
  ReadingMode,
  CatalogRating,
} from "@suwatte/daisuke";

const BASE_URL = "https://valirscans.org";

/**
 * ValirScans embeds page data server-side as a Next.js "Flight" RSC payload.
 * Real data looks like a JSON value, but is embedded inside an escaped JS
 * string literal within a much larger non-JSON document. We can't just
 * JSON.parse() the whole page — instead we locate the relevant JSON object
 * by anchor string, then carefully un-escape and parse just that slice.
 *
 * This is brittle by nature (Next.js internals can change), but it's the
 * only data source ValirScans exposes without client-side JS execution.
 */

type RawChapterListItem = {
  id: string;
  number: number;
  title: string;
  coverImage?: string;
  isLocked: boolean;
  publishedAt: string;
};

type RawSeries = {
  id: string;
  title: string;
  slug: string;
  altTitle?: string;
  originalTitle?: string;
  aliases?: string[];
  description?: string;
  coverImage: string;
  bannerImage?: string | null;
  status: "ONGOING" | "COMPLETED" | "CANCELLED" | "HIATUS" | string;
  type: "MANHWA" | "MANGA" | "MANHUA" | "COMIC" | "NOVEL" | string;
  rating?: number;
  chapterCount?: number;
  genre?: string[];
};

type RawPage = {
  id: string;
  pageNumber: number;
  imageUrl: string;
  width?: number;
  height?: number;
  isEncrypted?: boolean;
};

/**
 * Pulls the first balanced JSON object/array starting at `startIdx` out of a
 * larger string. Needed because the JSON we want is embedded inside a JS
 * string with escaped quotes, surrounded by unrelated trailing content we
 * don't want to (and can't) parse.
 */
function extractBalancedJSON(source: string, startIdx: number): string {
  // NOTE: We intentionally do NOT try to track "inside a string" state here.
  // In this embedded format every quote character is backslash-escaped
  // (\"), while structural braces/brackets are never escaped. Attempting
  // string-awareness via escapeNext bookkeeping incorrectly consumes the
  // escaped quotes and desyncs depth tracking. Plain brace counting is
  // actually more reliable for this specific format.
  let depth = 0;
  let end = -1;

  for (let i = startIdx; i < source.length; i++) {
    const char = source[i];

    if (char === "{" || char === "[") {
      depth++;
    } else if (char === "}" || char === "]") {
      depth--;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }

  if (end === -1) {
    throw new Error("Could not find balanced JSON in source document");
  }

  return source.slice(startIdx, end);
}

/**
 * ValirScans' Next.js payload double-escapes quotes (since the JSON itself
 * lives inside a JS string literal that's itself embedded in HTML). We need
 * to unescape `\"` -> `"` and `\\` -> `\` before JSON.parse will work.
 */
function unescapeEmbeddedJSON(raw: string): string {
  return raw.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
}

/**
 * Finds the value belonging to `"key":` (in its escaped form, as it appears
 * literally in the raw document) and extracts just that value's JSON span
 * — whether it's an object or an array — without making assumptions about
 * what (if anything) encloses it. This sidesteps bugs from treating
 * sibling keys as if they were nested inside one another.
 */
function extractJSONValueForKey<T>(html: string, key: string): T {
  // Matches the escaped form as it appears in the raw document, e.g.
  // \"slug\": is searched for as the literal characters \"slug\":
  const marker = `\\"${key}\\":`;
  const markerIdx = html.indexOf(marker);
  if (markerIdx === -1) {
    throw new Error(`Key "${key}" not found in page — site layout may have changed`);
  }

  const valueStart = markerIdx + marker.length;
  const firstChar = html[valueStart];
  if (firstChar !== "{" && firstChar !== "[") {
    throw new Error(
      `Expected key "${key}" to map to an object/array, found "${firstChar}" instead`
    );
  }

  const rawSlice = extractBalancedJSON(html, valueStart);
  const cleaned = unescapeEmbeddedJSON(rawSlice);
  return JSON.parse(cleaned) as T;
}

function mapContentType(type: string): ContentType {
  switch (type.toUpperCase()) {
    case "MANGA":
      return ContentType.MANGA;
    case "MANHUA":
      return ContentType.MANHUA;
    case "MANHWA":
      return ContentType.MANHWA;
    case "NOVEL":
    case "WEB NOVEL":
      return ContentType.NOVEL;
    default:
      return ContentType.COMIC;
  }
}

function mapPublicationStatus(status: string): PublicationStatus {
  switch (status.toUpperCase()) {
    case "ONGOING":
      return PublicationStatus.ONGOING;
    case "COMPLETED":
      return PublicationStatus.COMPLETED;
    case "CANCELLED":
      return PublicationStatus.CANCELLED;
    case "HIATUS":
      return PublicationStatus.HIATUS;
    default:
      return PublicationStatus.ONGOING;
  }
}

/**
 * ValirScans series URLs are structured as /series/{type}/{slug} where
 * `{type}` is "comic" for MANGA/MANHWA/MANHUA/COMIC and "novel" for NOVEL.
 * We store both in the contentId as "type/slug" so getContent/getChapters
 * can rebuild the correct URL without an extra lookup request.
 */
function buildContentId(urlType: string, slug: string): string {
  return `${urlType}/${slug}`;
}

function splitContentId(contentId: string): { urlType: string; slug: string } {
  const [urlType, slug] = contentId.split("/");
  return { urlType, slug };
}

export class ValirScans implements ContentSource {
  info: RunnerInfo = {
    id: "com.valirscans",
    name: "ValirScans",
    version: 1,
    rating: CatalogRating.SAFE,
    thumbnail: "icon.png",
    website: BASE_URL,
    supportedLanguages: ["en_US"],
  };

  config: SourceConfig = {
    // ValirScans sits behind Cloudflare's interactive challenge on first
    // visit; Suwatte will prompt the user to resolve it in an in-app
    // browser and reuse the resulting cookies for subsequent requests.
    cloudflareResolutionURL: BASE_URL,
  };

  private client = new NetworkClient();

  async getDirectoryConfig(_configID?: string): Promise<DirectoryConfig> {
    return {
      searchable: true,
      sort: {
        options: [
          { id: "updated", title: "Recently Updated" },
          { id: "bookmarked", title: "Most Bookmarked" },
          { id: "viewed", title: "Most Viewed" },
          { id: "longest", title: "Longest" },
          { id: "trending", title: "Trending" },
          { id: "rating", title: "Top Rated" },
          { id: "newest", title: "Newest" },
        ],
        default: { id: "updated", ascending: false },
        canChangeOrder: false,
      },
    };
  }

  async getDirectory(request: DirectoryRequest): Promise<PagedResult> {
    const params: Record<string, string> = {
      page: String(request.page ?? 1),
    };
    if (request.query) params.q = request.query;
    if (request.sort?.id) params.sort = request.sort.id;

    const res = await this.client.get(`${BASE_URL}/series`, { params });
    const html: string = res.data;

    const results = this.parseDirectoryHTML(html);
    return {
      results,
      // ValirScans paginates at 24 per page (confirmed from "Showing 24 of
      // N results" label); treat a short page as the last page.
      isLastPage: results.length < 24,
    };
  }

  /**
   * The /series listing is fully server-rendered HTML (no client JS needed),
   * so we parse it directly with regex rather than the JSON-extraction
   * helpers used elsewhere. This is intentionally tolerant of attribute
   * order/whitespace differences since it's matching against real markup,
   * not a strict schema.
   */
  private parseDirectoryHTML(html: string): Highlight[] {
    const highlights: Highlight[] = [];

    // Each card is anchored by its series link, e.g.:
    // <a href="/series/comic/our-guilds-idol?ref=browse">...
    const cardRegex =
      /<a href="\/series\/(comic|novel)\/([a-z0-9-]+)\?ref=browse">[\s\S]*?<img alt="([^"]+)"[\s\S]*?url=([^&"]+)[\s\S]*?(?:<div[^>]*>(MANHWA|MANGA|MANHUA|COMIC|WEB NOVEL)<\/div>)?/g;

    let match: RegExpExecArray | null;
    const seen = new Set<string>();

    while ((match = cardRegex.exec(html)) !== null) {
      const [, urlType, slug, rawTitle, encodedCover, badge] = match;
      const contentId = buildContentId(urlType, slug);
      if (seen.has(contentId)) continue;
      seen.add(contentId);

      const title = decodeHTMLEntities(rawTitle);
      const cover = decodeURIComponent(encodedCover);

      highlights.push({
        id: contentId,
        title,
        cover,
        webUrl: `${BASE_URL}/series/${urlType}/${slug}`,
        info: badge ? [badge] : undefined,
      });
    }

    return highlights;
  }

  async getContent(contentId: string): Promise<Content> {
    const { urlType, slug } = splitContentId(contentId);
    const res = await this.client.get(`${BASE_URL}/series/${urlType}/${slug}`);
    const html: string = res.data;

    const series = extractJSONValueForKey<RawSeries>(html, "series");
    const rawChapters = extractJSONValueForKey<RawChapterListItem[]>(html, "chapters");

    const chapters: Chapter[] = rawChapters
      .slice()
      .sort((a, b) => a.number - b.number)
      .map((ch, index) => ({
        chapterId: ch.id,
        number: ch.number,
        index,
        title: ch.title,
        date: new Date(ch.publishedAt),
        language: "en_US",
        webUrl: `${BASE_URL}/series/${urlType}/${slug}/chapter/${ch.number}`,
        thumbnail: ch.coverImage ? `${BASE_URL}${ch.coverImage}` : undefined,
      }));

    return {
      title: series.title,
      cover: series.coverImage.startsWith("http")
        ? series.coverImage
        : `${BASE_URL}${series.coverImage}`,
      additionalTitles: [
        ...(series.altTitle ? [series.altTitle] : []),
        ...(series.originalTitle ? [series.originalTitle] : []),
        ...(series.aliases ?? []),
      ].filter(Boolean),
      summary: series.description,
      status: mapPublicationStatus(series.status),
      contentType: mapContentType(series.type),
      recommendedPanelMode:
        mapContentType(series.type) === ContentType.NOVEL
          ? undefined
          : ReadingMode.WEBTOON,
      webUrl: `${BASE_URL}/series/${urlType}/${slug}`,
      chapters,
      properties: series.genre?.length
        ? [
            {
              id: "genres",
              title: "Genres",
              tags: series.genre.map((g) => ({
                id: g.toLowerCase().replace(/\s+/g, "-"),
                title: g,
              })),
            },
          ]
        : undefined,
    };
  }

  async getChapters(contentId: string): Promise<Chapter[]> {
    const content = await this.getContent(contentId);
    return content.chapters ?? [];
  }

  async getChapterData(
    contentId: string,
    chapterId: string,
    chapter?: Chapter
  ): Promise<ChapterData> {
    const { urlType, slug } = splitContentId(contentId);

    // We need the chapter *number* to build the URL, but only have the
    // chapterId (an opaque CMS id) unless the caller passed the Chapter
    // object along (Suwatte usually does). Fall back to re-fetching the
    // series chapter list to resolve number -> id if it wasn't provided.
    let chapterNumber = chapter?.number;
    if (chapterNumber === undefined) {
      const chapters = await this.getChapters(contentId);
      const match = chapters.find((c) => c.chapterId === chapterId);
      if (!match) {
        throw new Error(`Chapter ${chapterId} not found for ${contentId}`);
      }
      chapterNumber = match.number;
    }

    const res = await this.client.get(
      `${BASE_URL}/series/${urlType}/${slug}/chapter/${chapterNumber}`
    );
    const html: string = res.data;

    const rawPages = extractJSONValueForKey<RawPage[]>(html, "pages");

    const pages = rawPages
      .slice()
      .sort((a, b) => a.pageNumber - b.pageNumber)
      .map((p) => ({ url: p.imageUrl }));

    return { pages };
  }
}

function decodeHTMLEntities(input: string): string {
  return input
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}
