// Registers mySB as a GitHub App and stores its login secret.
//   node scripts/setup-github.mjs https://mysb.<you>.workers.dev
// You press the button on GitHub. Secrets go to Cloudflare and .dev.vars, never to the screen.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'

const site = process.argv[2] && new URL(process.argv[2]).origin
if (!site?.startsWith('https://')) {
  console.error('Give the address of the deployed app, for example https://mysb.name.workers.dev')
  process.exit(1)
}
if (existsSync('.dev.vars')) {
  console.error('.dev.vars already exists, so a GitHub App is probably set up. Move that file away to start over.')
  process.exit(1)
}

const PORT = 4180
const state = randomBytes(16).toString('hex')
const manifest = {
  name: `mySB journal ${randomBytes(2).toString('hex')}`,
  url: site,
  description: 'A private journal that connects your days. Entries are kept in a repository you choose.',
  hook_attributes: { url: `${site}/auth/unused`, active: false },
  redirect_url: `http://localhost:${PORT}/done`,
  callback_urls: [`${site}/auth/callback`, 'http://localhost:4173/auth/callback'],
  setup_url: `${site}/auth/installed`,
  public: true,
  default_permissions: { contents: 'write', metadata: 'read' },
  default_events: [],
}
const page = (body) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Set up mySB</title>
<style>body{font:17px/1.5 system-ui;max-width:460px;margin:16vh auto;padding:0 20px;color:#221f2e;background:#eceaf4}button{font:inherit;font-weight:600;padding:12px 20px;border:0;border-radius:12px;background:#6a3f98;color:#fff;cursor:pointer}</style>${body}`
const attr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`)
  const send = (status, body) => res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' }).end(page(body))
  if (url.pathname === '/')
    return send(
      200,
      `<h1>Set up GitHub login</h1><p>This registers mySB in your GitHub account. It can only read and write files in repositories people choose to share with it. On the next page you can change the name, then press <b>Create GitHub App</b>.</p>
<form method="post" action="https://github.com/settings/apps/new?state=${state}"><input type="hidden" name="manifest" value="${attr(JSON.stringify(manifest))}"><button>Continue to GitHub</button></form>`,
    )
  if (url.pathname !== '/done') return send(404, '<h1>Not found</h1>')
  if (url.searchParams.get('state') !== state) return send(400, '<h1>This link doesn’t belong to this setup</h1><p>Start again from the first page.</p>')
  try {
    const r = await fetch(`https://api.github.com/app-manifests/${encodeURIComponent(url.searchParams.get('code'))}/conversions`, {
      method: 'POST',
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'mySB-setup' },
    })
    if (!r.ok) throw new Error(`GitHub answered ${r.status}.`)
    const app = await r.json()
    const vars = () => ({
      GITHUB_CLIENT_ID: app.client_id,
      GITHUB_CLIENT_SECRET: app.client_secret,
      GITHUB_APP_SLUG: app.slug,
      SESSION_KEY: randomBytes(32).toString('base64'),
    })
    const local = Object.entries(vars()).map(([k, v]) => `${k}="${v}"`)
    writeFileSync('.dev.vars', local.join('\n') + '\n', { mode: 0o600 })
    const put = spawnSync('npx', ['wrangler', 'secret', 'bulk'], { input: JSON.stringify(vars()), encoding: 'utf8' })
    if (put.status !== 0) throw new Error('The secrets are in .dev.vars, but Cloudflare didn’t accept them: ' + (put.stderr || put.stdout).slice(-400))
    console.log(`Done. GitHub App: https://github.com/apps/${app.slug}`)
    send(200, `<h1>GitHub login is ready</h1><p>You can close this page and open <a href="${attr(site)}/#/settings">mySB</a>.</p>`)
    server.close()
  } catch (err) {
    console.error(err.message)
    send(500, '<h1>Setup didn’t finish</h1><p>Look at the terminal for the reason.</p>')
    process.exitCode = 1
    server.close()
  }
})
server.listen(PORT, 'localhost', () => console.log(`Open http://localhost:${PORT} to set up GitHub login.`))
