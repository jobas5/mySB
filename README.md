# mySB

A private journal that connects your days. Write daily entries with photos and
moods, and link people, places and ideas with `[[double brackets]]`. Every page
collects the days that mention it.

Entries are stored on your device. If you connect GitHub, they also sync with a
private repository you choose, straight from the browser. The server only handles
login and never sees a journal.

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

1. `npx wrangler login`, then `npm run deploy`. Note the address it prints.
2. `node scripts/setup-github.mjs <address>` registers a GitHub App with access to
   repository contents only, and stores its secret on Cloudflare and in `.dev.vars`.

Keep `.dev.vars` private. Git ignores it.

## How sync works

Each device remembers the last version it shared with GitHub. Changes to different
parts of an entry are merged. If two devices change the same words, both versions
are kept. Deleted entries go to Recently Deleted on other devices. Files mySB didn't
write are never changed, but unused pictures it stored in `photos` are removed.

## Code

- `src/lib/text.ts`: links, tags, search and previews
- `src/lib/markdown.ts`: the Markdown file format, readable by Obsidian
- `src/lib/store.ts`: entries in memory and in IndexedDB
- `src/lib/backup.ts`: export and import
- `src/sync/engine.ts`: two-way sync; `merge.ts` combines edits from two devices
- `src/sync/github.ts`: the GitHub calls sync uses
- `worker/index.ts`: GitHub login on Cloudflare
- `src/ui`: screens and the CodeMirror editor

## Plan

1. **Local app** (done)
2. **GitHub login and sync, Cloudflare hosting, install on Android** (in progress)
3. Import from Apple Journal
4. Landing page, demo, app lock, "on this day"
5. Mac and Windows downloads, Google Drive, encryption, graph view
