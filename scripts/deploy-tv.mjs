// Builds the webOS package and installs it on a rooted LG TV (Homebrew Channel SSH), then launches it.
//
//   npm run tv                 build, install, launch
//   npm run tv -- --no-build   install the last build in out/
//
// TV_HOST (default 192.168.68.136) and TV_KEY (default ~/.ssh/id_ed25519) pick the TV and the SSH key.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const host = process.env.TV_HOST || '192.168.68.136'
const key = process.env.TV_KEY || join(homedir(), '.ssh', 'id_ed25519')
const appId = 'org.moonfin.webos'
const remoteIpk = '/tmp/moonfin-dev.ipk'
const ssh = ['-i', key, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'ConnectTimeout=10', `root@${host}`]

const fail = (msg) => {
  console.error(`\n[tv] ${msg}`)
  process.exit(1)
}
const step = (msg) => console.log(`\n[tv] ${msg}`)

if (!process.argv.includes('--no-build')) {
  step('building')
  const r = spawnSync('npm', ['run', 'package:webos'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' })
  if (r.status !== 0) fail('build failed')
}

const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const ipk = join(root, 'out', `Moonfin_webOS_v${version}.ipk`)
if (!existsSync(ipk)) fail(`no package at ${ipk}`)

step(`copying ${ipk} to ${host}`)
const copy = spawnSync('ssh', [...ssh, `cat > ${remoteIpk}`], { input: readFileSync(ipk), stdio: ['pipe', 'inherit', 'inherit'] })
if (copy.status !== 0) fail(`could not copy to ${host} over SSH (is the TV on, and is SSH enabled in Homebrew Channel?)`)

step('installing')
const params = JSON.stringify({ id: appId, ipkUrl: remoteIpk, subscribe: true })
await new Promise((resolve) => {
  const p = spawn('ssh', [...ssh, `luna-send-pub -i luna://com.webos.appInstallService/dev/install '${params}'`])
  let buf = ''
  let done = false
  let last = ''
  const finish = (ok, msg) => {
    if (done) return
    done = true
    p.kill()
    if (!ok) fail(msg)
    resolve()
  }
  p.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      let msg
      try { msg = JSON.parse(line) } catch { continue }
      if (msg.returnValue === false || msg.details?.errorCode) finish(false, `install failed: ${line}`)
      const state = msg.details?.state
      if (state && state !== last) process.stdout.write(`  ${(last = state)}\n`)
      if (state === 'installed') finish(true)
      if (/fail/i.test(state || '')) finish(false, `install failed: ${line}`)
    }
  })
  p.stderr.pipe(process.stderr)
  p.on('exit', () => finish(false, 'installer exited before reporting "installed"'))
  setTimeout(() => finish(false, 'install timed out after 3 minutes'), 180000)
})

step('launching')
// luna-send only prints when it has a terminal, hence -tt.
spawnSync('ssh', ['-tt', ...ssh, `rm -f ${remoteIpk}; luna-send -n 1 luna://com.webos.applicationManager/launch '{"id":"${appId}"}' >/dev/null; exit`], { stdio: 'inherit' })
console.log(`\n[tv] Moonfin ${version} is installed and launched on ${host}`)
