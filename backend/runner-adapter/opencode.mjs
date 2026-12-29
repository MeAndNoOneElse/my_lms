// Run only INSIDE an operator-provisioned sandbox. Not a containment boundary.
// Bun + a pinned, compatible @opencode/sdk V2 installed in the sandbox image.
import { OpenCode } from '@opencode/sdk'
import { gatewayFetch } from './provider-bridge.mjs'

const emit = (type, fields = {}) => process.stdout.write(JSON.stringify({ type, ...fields }) + '\n')
console.log = console.info = console.debug = () => {}

const perms = [
  { action: '*', resource: '*', effect: 'deny' },
  ...['read', 'edit', 'grep', 'glob'].map((action) => ({ action, resource: '*', effect: 'allow' })),
  ...['read', 'edit'].flatMap((action) => ['.opencode/*', 'opencode.json*', '.env*', '.git/*']
    .map((resource) => ({ action, resource, effect: 'deny' }))),
]

async function run() {
  if (process.cwd() !== '/workspace' || process.env.LMS_ISOLATED_OPENCODE !== '1') throw Error()
  const check = process.argv.slice(2)
  if (!check[0]?.startsWith('/')) throw Error()
  const raw = await Bun.stdin.text()
  if (raw.length > 20000) throw Error()
  const input = JSON.parse(raw)
  const grantFile = Bun.file('/run/grant.json')
  const grant = await grantFile.exists() ? await grantFile.json() : null
  if (process.env.LMS_ONE_SHOT === '1' && !grant) throw Error()
  if (grant && grant.model !== input.model) throw Error()
  const [providerID, ...modelID] = input.model.split('/')
  const model = { providerID, id: modelID.join('/') }
  // Idempotent create and stable resume, including interruption before the first event.
  const id = input.session_id ?? `ses_lms_${input.run_id.replaceAll('-', '')}`
  if (!/^ses_[A-Za-z0-9_-]{1,100}$/.test(id)) throw Error()
  let host
  try {
    host = await OpenCode.create(grant ? {
      database: { path: '/state/sdk.sqlite3' },
      config: { file: '/config/opencode.json', project: false, claude: false },
      instructions: { claude: false }, models: { fetch: false },
      fs: { filewatcher: false, fff: false },
      fetch: input.session_id ? gatewayFetch(grant) : async () => new Response(null, { status: 403 }),
      log: { emit: () => {} },
    } : {})
    const location = { directory: '/workspace' }
    const session = input.session_id ? await host.sessions.get({ sessionID: id }) : await host.sessions.create({
      id, title: 'LMS isolated test project', location, model,
      permissions: grant ? [
        { action: '*', resource: '*', effect: 'deny' },
        ...['README.md', 'result.txt'].map((resource) => ({ action: 'read', resource, effect: 'allow' })),
        { action: 'edit', resource: 'result.txt', effect: 'allow' },
      ] : perms,
    })
    if (session?.id !== id || session.location?.directory !== '/workspace') throw Error()
    emit('session', { id })
    emit('plan')
    if (grant) {
      if (!input.session_id) {
        emit('checkpoint')
        return
      }
      if (await Bun.file('/workspace/result.txt').text() !== 'pending\n') throw Error()
    }
    const turn = await host.sessions.prompt({
      sessionID: id,
      id: `msg_lms_${input.run_id.replaceAll('-', '')}_${input.job_id}`,
      text: 'Continue the synthetic test project in this workspace. Work on files only. '
        + 'Do not change runner configuration, do not publish, and do not use real or personal data. '
        + 'An independent, fixed check runs after this turn. Project brief:\n'
        + JSON.stringify(grant ? {
          title: 'Synthetic one-shot fixture',
          goal: 'Edit only result.txt so that its single line reads LMS SANDBOX OK.',
          criteria: 'Use the edit tool; do not run commands or write other files.',
        } : { title: input.title, goal: input.goal, criteria: input.criteria }),
    })
    if (turn.id !== `msg_lms_${input.run_id.replaceAll('-', '')}_${input.job_id}`) throw Error()
    emit('execution')
    await host.experimental.session.wait({ sessionID: id })
    const result = await host.sessions.get({ sessionID: id })
    if (result.outcome !== 'succeeded') throw Error()
  } finally {
    await host?.close()
  }
  // Fixed argv from the administrator/image; never shell or a command from the brief.
  const proc = Bun.spawn(check, { cwd: '/workspace', env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  if (await proc.exited !== 0) {
    emit('checks_failed')
    throw Error()
  }
  emit('checks_passed')
  emit('demo')
  emit('done')
}

try { await run() } catch { process.exitCode = 1 }
