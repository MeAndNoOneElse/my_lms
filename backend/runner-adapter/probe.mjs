import { OpenCode } from '@opencode/sdk'
import { existsSync } from 'node:fs'

function verify(value) { if (!value) throw new Error('Offline check failed') }
verify(process.cwd() === '/workspace' && process.env.HOME === '/home/isolated')
verify(!existsSync('/run/provider.sock') && !existsSync('/etc/resolv.conf') && !existsSync('/usr/bin/git'))
verify(!existsSync('/home/host-sentinel') && !existsSync('/workspace/backend'))
verify((await Bun.file('/proc/net/dev').text()).split('\n').filter((line) => line.includes(':'))
  .map((line) => line.split(':')[0].trim()).join(',') === 'lo')
let readonly = false
try { await Bun.write('/opt/runtime/nonwritable', 'probe') } catch { readonly = true }
verify(readonly)
await Bun.write('/state/probe-marker', 'isolated\n')

const id = 'ses_lms_offline_contract'
const sdk = await OpenCode.create({
  database: { path: '/state/sdk.sqlite3' }, config: { project: false, claude: false },
  models: { fetch: false }, fetch: async () => new Response(null, { status: 403 }),
})
try {
  if (process.argv[2] !== 'resume') {
    const created = await sdk.sessions.create({ id, title: 'Offline contract', location: { directory: '/workspace' } })
    verify(created.id === id && created.location?.directory === '/workspace')
  }
  const readback = await sdk.sessions.get({ sessionID: id })
  verify(readback.id === id && readback.location.directory === '/workspace')
  verify(typeof sdk.experimental?.session?.wait === 'function')
} finally {
  await sdk.close()
}
console.log(`PASS: mount, environment, network namespace and embedded session ${process.argv[2] === 'resume' ? 'reopen' : 'create/get'} (no prompt)`)
