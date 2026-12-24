// Sends one Telegram message when the wallet gets no new vouchers for STALL_HOURS. Silent otherwise.
// An empty wallet with the faucet closed for everyone needs nobody: the farm goes on by itself when it opens.
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { promisify } from 'node:util'

const HOURS = Number(process.env.STALL_HOURS ?? 6)
const FILE = process.env.WATCH_FILE ?? '.state/watch.json'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitingForFaucet() {
  if (!(Number(s.flop) < 3.6)) return false // enough for a session, or not known
  try {
    const { signingHeld, faucet } = await (await fetch('https://faucet.flop.network/limits', { signal: AbortSignal.timeout(30_000) })).json()
    return signingHeld === true || faucet.agent.queue.accepting === false
  } catch {
    return false
  }
}
let s = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : { vouchers: 0, since: Date.now(), told: false }

for (;;) {
  try {
    const { stdout } = await promisify(execFile)('node', ['farm.mjs', 'status'], { timeout: 300_000 })
    const m = stdout.match(/([\d.]+) FLOP free.* ([\d.]+) Agent vouchers/)
    if (!m) throw new Error('no balance in the status output')
    s.flop = m[1]
    if (Number(m[2]) > s.vouchers) s = { ...s, vouchers: Number(m[2]), since: Date.now(), told: false }
  } catch (error) {
    delete s.flop
    console.log(new Date().toISOString(), 'status failed:', error.message.split('\n')[0]) // still counts as no new vouchers
  }
  const hours = (Date.now() - s.since) / 3_600_000
  if (hours >= HOURS && !s.told && !(await waitingForFaucet())) {
    const text = `⚠️ Farm FLOP: ${Math.floor(hours)} giờ chưa có thêm voucher.\nVí: ${s.vouchers} voucher, ${s.flop ?? '?'} FLOP.\nMở Claude, gõ /z flop-farming rồi nhờ kiểm tra log trên VPS.`
    try {
      const r = await fetch(`https://api.telegram.org/bot${process.env.GROW_BOT}/sendMessage`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(30_000),
        body: JSON.stringify({ chat_id: process.env.TELE_UID, text }),
      })
      s.told = r.ok // a failed send is tried again next time
      console.log(new Date().toISOString(), 'telegram', r.status)
    } catch (error) {
      console.log(new Date().toISOString(), 'telegram failed:', error.name) // never print the URL: it holds the token
    }
  }
  writeFileSync(FILE, JSON.stringify(s))
  if (process.argv.includes('--once')) break
  await sleep(30 * 60_000)
}
