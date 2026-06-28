# ValirScans Suwatte Runner

A Suwatte content source for [valirscans.org](https://valirscans.org), reading
manhwa/manga/comics directly from the site's own server-rendered data.

## How it works

ValirScans is a Next.js (App Router) site. Rather than exposing a clean JSON
API, it embeds page data as serialized "React Server Component" payloads
inside `<script>` tags on each page. This runner extracts the relevant JSON
fragments directly out of the raw HTML for three pages:

| Suwatte feature | Source page | Data extracted |
|---|---|---|
| Search / Browse | `/series` | Series cards: title, slug, cover, type, status |
| Series details + chapter list | `/series/{type}/{slug}` | Full series metadata + every chapter (id, number, title) |
| Chapter reader | `/series/{type}/{slug}/chapter/{n}` | Ordered list of page image URLs |

No client-side API calls are needed — everything is present in the initial
HTML response, which is what makes this approach viable at all.

### A quirk worth knowing about

The embedded JSON is **double-escaped** (quotes appear as `\"` instead of
`"`, since the JSON lives inside a JS string literal embedded in the page).
Naive brace-counting that tries to track "am I inside a string" gets
confused by this, since *every* quote is already escaped. The extraction
logic in `src/ValirScans.ts` (`extractBalancedJSON`) deliberately ignores
string context and counts raw `{`/`[`/`}`/`]` characters only — which works
because, empirically, this site never puts a literal unescaped brace
character inside a string value.

Also: `series` and `chapters` are **sibling keys** in the underlying data
(not nested inside one another), despite appearing close together in the
raw text. They're extracted independently via `extractJSONValueForKey` and
merged in `getContent`.

## Cloudflare

ValirScans sits behind a Cloudflare interactive challenge on first visit
(and periodically thereafter). The runner declares
`cloudflareResolutionURL` in its `SourceConfig`, which tells Suwatte to pop
open an in-app browser for the user to solve the challenge once; Suwatte
then reuses the resulting cookies for subsequent requests made by this
runner. This is the standard mechanism other Cloudflare-protected Suwatte
sources use — no special handling was needed in the runner code itself.

If chapters or search stop loading with network errors, it likely means
the Cloudflare clearance has expired — re-resolving it from Suwatte's
source settings page should fix it.

## Project structure

```
src/
  runners/
    valirscans/
      index.ts        — entry point exporting `Target` (what Suwatte loads)
      ValirScans.ts    — the actual ContentSource implementation
assets/
  icon.png             — runner icon shown in the "Add To Suwatte" page
test/
  run.ts               — test harness using real captured HTML fixtures
test-fixtures/
  listing.html         — captured /series page
  series.html          — captured /series/comic/our-guilds-idol page
  chapter.html         — captured /series/comic/our-guilds-idol/chapter/1 page
.github/workflows/
  deploy.yml           — builds & deploys to GitHub Pages on every push
```

This matches the layout expected by Suwatte's own official build tool,
[`@suwatte/cli`](https://github.com/Suwatte/CLI) — each runner lives in its
own folder under `src/runners/`, and the CLI handles compiling, bundling,
and generating the "Add To Suwatte" landing page automatically.

## Building

```bash
npm install
npx tsc --noEmit      # type-check against the real @suwatte/daisuke types
npx tsx test/run.ts   # run tests against captured fixtures
node build.mjs        # produce dist/com.valirscans.js
```

## Building

```bash
npm install
npx tsc --noEmit      # type-check against the real @suwatte/daisuke types
npx tsx test/run.ts   # run tests against captured fixtures
npx daisuke build     # produce the stt/ folder (runner + landing page)
```

`daisuke build` produces an `stt/` folder containing:
- `index.html` + `main.css` — the "Add To Suwatte" landing page
- `runners.json` — the manifest Suwatte reads to know what's in this list
- `runners/valirscans.stt` — the actual compiled, bundled runner

`stt/` is what needs to be hosted publicly (see below) — nothing else in
the repo needs to be deployed.

## Hosting on GitHub Pages (step by step)

This is the easiest free way to host a runner, and it's what the official
Suwatte template repos use. A GitHub Actions workflow
(`.github/workflows/deploy.yml`) is already included and does the
build-and-deploy automatically — you just need to turn Pages on once.

**1. Create a new GitHub repository**

Go to [github.com/new](https://github.com/new), give it any name (e.g.
`valirscans-suwatte`), set it to **Public** (GitHub Pages requires this on
free accounts), and create it without a README (we already have one).

**2. Push this project to it**

From inside this project folder:

```bash
git init
git add .
git commit -m "Initial commit"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO_NAME.git
git push -u origin main
```

**3. Turn on GitHub Pages, pointed at GitHub Actions**

In your new repo on github.com:
- Go to **Settings → Pages**
- Under "Build and deployment" → **Source**, choose **GitHub Actions**
  (not "Deploy from a branch" — we want the workflow to handle it)

That's it — no further config needed. The moment you pushed in step 2,
the workflow in `.github/workflows/deploy.yml` already ran automatically.

**4. Watch the build run**

Go to the **Actions** tab in your repo. You should see a "Build and Deploy
Runner" run in progress (or already finished with a green check). If it
failed, click into it — the most common cause is a typo from manually
editing `ValirScans.ts`; the error log will point at the exact line.

**5. Find your live URL**

Once the workflow finishes (green check), go back to **Settings → Pages**
— GitHub will show your live URL near the top, something like:

```
https://YOUR_USERNAME.github.io/YOUR_REPO_NAME/
```

**6. Add it to Suwatte**

Open that URL in mobile Safari (or any browser on your device) and tap
**"Add To Suwatte"**. This triggers Suwatte's `suwatte://list?url=...`
deep link, which opens the app and offers to add the whole list. From
there, find "ValirScans" under Sources and tap **GET**.

**Updating later:** any time you change `ValirScans.ts` and push to
`main`, the workflow rebuilds and redeploys automatically — no manual
steps needed after the first setup. In Suwatte, runners can be refreshed
from the source's settings page to pull the latest version.

## Installing without GitHub Pages

If you'd rather not use GitHub, any static file host works the same way —
upload the contents of the `stt/` folder (after running `npx daisuke
build` locally) anywhere public, then open that URL in a browser and tap
"Add To Suwatte", same as step 6 above.

## Compatibility

Built against `@suwatte/daisuke@3.0.8` (the latest published types at time
of writing) and tested against Suwatte v7 build 20. If a future Suwatte
update changes the Daisuke interface shape, `npx tsc --noEmit` will
surface any breakage immediately as type errors against the new package.

## Known limitations / things that could break this

- **This entirely depends on Next.js's internal RSC serialization format,
  which is not a public API.** A ValirScans framework upgrade could change
  the escaping or structure without warning. If parsing starts failing,
  the `extractJSONValueForKey` calls in `ValirScans.ts` are the first
  place to check — re-capture a fresh page source and diff against
  `test-fixtures/` to see what changed.
- The directory/search HTML parsing uses a regex against the rendered
  markup (not JSON), since that page doesn't embed structured data the
  same way. This is the most likely thing to break if ValirScans changes
  its card markup/styling.
- Locked/paid chapters (`isLocked: true` in the raw chapter data) are not
  specially handled — they'll appear in the chapter list but will likely
  fail or show purchase-gated content when opened, same as visiting them
  in a browser while logged out.
- No authentication/login flow is implemented, so any user-specific
  content (unlocked chapters, library, etc.) isn't accessible through the
  runner — only what's publicly visible.
