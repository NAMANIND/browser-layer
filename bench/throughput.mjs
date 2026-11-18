// ComputeSDK's browser-throughput workload (github.com/computesdk/benchmarks, benchmarks/browser) run through
// browser-layer's own verbs: per article, the same 10 actions, each timed; scored with their formula.
// A verb is one CLI call, so a timing includes starting the CLI. Our answers to `tab` and `click` already carry the
// page, so the waits and reads that follow cost little: that is the tool's real cost for this loop.
// Usage: node bench/throughput.mjs [sessions=3] [pauseSec=15]     (needs `npm run build`; reaches en.wikipedia.org)
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const cli = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js')

// One browser home for the run, every call timed.
function runner() {
  const home = mkdtempSync(join(tmpdir(), 'throughput-'))
  mkdirSync(join(home, 'out'))
  const env = { ...process.env, BROWSER_LAYER_HOME: home }
  const calls = []
  const bl = (...args) => new Promise(done => {
    const began = Date.now()
    execFile(process.execPath, [cli, ...args], { env, maxBuffer: 1 << 28 }, (_, stdout, stderr) => {
      calls.push({ ms: Date.now() - began })
      done((stdout + stderr).trim())
    })
  })
  return { calls, bl, out: name => join(home, 'out', name), end: async () => { await bl('stop'); rmSync(home, { recursive: true, force: true }) } }
}

const sessions = Number(process.argv[2] ?? 3)
// Wikipedia answers 429 to one address loading many articles back to back; ComputeSDK pauses the same way.
const pauseMs = Number(process.argv[3] ?? 15) * 1000
const ACTIONS = 10
const CAP = 30_000 // their action timeout, and the latency at which a score reaches 0

const bad = /^error|^blocked|no content yet/m
const heading = answer => answer.match(/"(.+?) - Wikipedia"/)?.[1]
const centile = (list, p) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : 0 }
const median = list => centile(list, 0.5)
const latencyScore = ms => Math.max(0, 100 * (1 - ms / CAP))

async function session(t, url) {
  const log = []
  const act = async (type, run, ok) => {
    const before = t.calls.length
    let answer = ''
    try { answer = await run() } catch (e) { answer = `error: ${e.message}` }
    const ms = t.calls.slice(before).reduce((n, c) => n + c.ms, 0)
    const success = !bad.test(answer) && ok(answer)
    log.push({ type, ms, success })
    return answer
  }
  const skip = type => log.push({ type, ms: 0, success: false })

  const first = await act('navigate', () => t.bl('tab', url), a => /^tab \d+\s+https:\/\/en\.wikipedia\.org\/wiki\//.test(a) && !!heading(a))
  const h1 = heading(first)
  if (!log[0].success) { for (const type of ['waitForSelector', 'screenshot', 'textContent', 'click', 'waitForSelector', 'screenshot', 'textContent', 'goBack', 'waitForSelector']) skip(type); return log }

  await act('waitForSelector', () => t.bl('wait', h1), () => true)
  await act('screenshot', () => t.bl('screenshot', t.out('a.png')), a => /^saved /.test(a))
  await act('textContent', () => t.bl('find', h1), a => a.includes(`# ${h1}`))

  const here = decodeURIComponent(new URL(url).pathname.slice(6))
  let next
  const clicked = await act('click', async () => {
    // find answers 20 lines a page, the navigation first: read pages until the article's own links are reached.
    let link
    for (let page = 1; page <= 6 && !link; page++) {
      const lines = await t.bl('find', 'e', '--urls', '--page', String(page))
      const slugs = [...lines.matchAll(/\[(\d+)\] link "[^"]*" → https:\/\/en\.wikipedia\.org\/wiki\/([^\s#]+)/g)]
      link = slugs.find(m => !decodeURIComponent(m[2]).includes(':') && decodeURIComponent(m[2]) !== here && m[2] !== 'Main_Page')
    }
    if (!link) return 'error: no article link'
    return t.bl('click', link[1])
  }, a => !!heading(a))
  next = heading(clicked)
  if (!log[4].success) { for (const type of ['waitForSelector', 'screenshot', 'textContent', 'goBack', 'waitForSelector']) skip(type); return log }

  await act('waitForSelector', () => t.bl('wait', next), () => true)
  await act('screenshot', () => t.bl('screenshot', t.out('b.png')), a => /^saved /.test(a))
  await act('textContent', () => t.bl('find', next), a => a.includes(`# ${next}`))
  await act('goBack', () => t.bl('back'), a => a.includes(h1))
  await act('waitForSelector', () => t.bl('wait', h1), () => true)
  return log
}

const rounds = []
const t = runner()
for (let i = 0; i < sessions; i++) {
  if (i) await new Promise(done => setTimeout(done, pauseMs))
  const url = (await fetch('https://en.wikipedia.org/wiki/Special:Random', { method: 'HEAD' })).url
  const actions = await session(t, url)
  if (process.env.DEBUG) console.log(actions)
  const done = actions.filter(a => a.success).length
  const taskMs = actions.reduce((n, a) => n + a.ms, 0)
  rounds.push({ url, actions, done, taskMs, aps: taskMs ? done / (taskMs / 1000) : 0 })
  console.log(`${i + 1}/${sessions} ${decodeURIComponent(url.split('/wiki/')[1])}: ${done}/${ACTIONS} actions, ${taskMs} ms, ${rounds[i].aps.toFixed(2)}/s`)
  await t.bl('close', '--all')
}
await t.end()

// Their rule: a session that dropped an action counts against the success rate and its timings are left out.
const full = rounds.filter(r => r.done === ACTIONS)
const success = full.length / rounds.length
const screenshots = full.flatMap(r => r.actions.filter(a => a.type === 'screenshot').map(a => a.ms))
const aps = median(full.map(r => r.aps))
const taskMedian = median(full.map(r => r.taskMs))
const taskP95 = centile(full.map(r => r.taskMs), 0.95)
const screenshotMedian = median(screenshots)
const throughput = Math.min(100, 10 * aps)
const composite = success * (0.40 * throughput + 0.25 * latencyScore(taskMedian) + 0.20 * latencyScore(taskP95) + 0.15 * latencyScore(screenshotMedian))
const summary = { sessions, success, actionsPerSecond: aps, taskMedianMs: taskMedian, taskP95Ms: taskP95, screenshotMedianMs: screenshotMedian, composite }
console.log(summary)
writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'results', 'throughput.json'), JSON.stringify({ summary, rounds }, null, 2))
