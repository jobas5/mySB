# mySB

Try it: https://mysb.jobas.ai.id

A private journal that connects your days. Write daily entries with photos and
moods, and link people, places and ideas with `[[double brackets]]`. Every page
collects the days that mention it.

Entries are stored on your device. If you connect GitHub, they also sync with a
private repository you choose, straight from the browser. The server handles login
and never sees your text. On your own copy it can also keep your photos in
Cloudflare R2; everyone else's photos stay in their own repository.

## Run it

```bash
npm install
npm run app
```

This builds the app and opens http://localhost:4173. Install it from the browser
to give it its own window: in Chrome or Edge use the install icon in the address
bar, in Safari use File > Add to Dock. Once it has loaded, it also opens while the
server is off.

Entries belong to one browser and one address. `npm run dev` uses port 5173, so it
has a separate, empty journal. Move entries with Settings > Export and Import backup.

## Develop

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server |
| `npm test` | Tests |
| `npm run check` | Type check |
| `npm run build` | Production build in `dist` |
| `npm run serve` | Serve `dist` with the login Worker on port 4173 |
| `npm run deploy` | Test, build and publish to Cloudflare |

## Set up your own copy

1. In `wrangler.jsonc`, remove `routes`, `HOME_URL`, `PHOTO_OWNERS` and `r2_buckets`,
   or change them to your own. To keep photos in R2, turn R2 on in the Cloudflare
   dashboard, run `npx wrangler r2 bucket create mysb-photos`, and set `PHOTO_OWNERS`
   to your GitHub user id (`gh api user --jq .id`).
2. `npx wrangler login`, then `npm run deploy`. Note the address it prints.
3. `node scripts/setup-github.mjs <address>` registers a GitHub App with access to
   repository contents only, and stores its secret on Cloudflare and in `.dev.vars`.

Keep `.dev.vars` private. Git ignores it.

## How sync works

Each device remembers the last version it shared with GitHub. Changes to different
parts of an entry are merged. If two devices change the same words, both versions
are kept. Deleted entries go to Recently Deleted on other devices. Files mySB didn't
write are never changed, but unused pictures it stored in `photos` are removed.

With R2, photos already in the repository move there. The bucket is private, only the
owner's login can reach it, and uploads stop at 9 GB to stay within the free 10 GB.

## Code

- `src/lib/text.ts`: links, tags, search and previews
- `src/lib/markdown.ts`: the Markdown file format, readable by Obsidian
- `src/lib/store.ts`: entries, pages and categories in memory and in IndexedDB
- `src/lib/lock.ts`: the app lock. It hides the journal on a device; it does not encrypt it
- `src/lib/backup.ts`: export and import; `apple.ts` reads Apple Journal exports
- `src/sync/engine.ts`: two-way sync; `merge.ts` combines edits from two devices
- `src/sync/github.ts`: the GitHub calls sync uses
- `src/sync/vault.ts` and `worker/photos.ts`: photos in R2
- `worker/index.ts`: GitHub login on Cloudflare
- `src/ui`: screens and the CodeMirror editor

## Plan

1. **Local app** (done)
2. **GitHub login and sync, Cloudflare hosting, install on Android** (done)
3. **Import from Apple Journal** (done, except video)
4. Categories and app lock (done), landing page, demo, "on this day"
5. Mac and Windows downloads, Google Drive, encryption, graph view
