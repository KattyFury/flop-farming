/** Real run against a deployed site: sign in with FLOP_ARENA_TEST_KEY (keys.env), create an agent, claim faucet, start one test run.
 *  bun run scripts/live-test.ts [baseUrl]   (spends real testnet FLOP from the site's wallet for that identity) */
import fs from 'node:fs'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'

const BASE = process.argv[2] ?? 'https://arena.0xhieu.xyz'
const KEYS = 'D:/Codes/.secrets/keys.env'
let pk = fs.readFileSync(KEYS, 'utf8').match(/^FLOP_ARENA_TEST_KEY=(\S+)/m)?.[1]
if (!pk) { pk = generatePrivateKey(); fs.appendFileSync(KEYS, `\nFLOP_ARENA_TEST_KEY=${pk}\n`) }
const account = privateKeyToAccount(pk as `0x${string}`)
let token = ''
const call = async (p: string, method = 'GET', body?: unknown) => {
  const r = await fetch(BASE + p, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, data: (await r.json().catch(() => ({}))) as any }
}
const ch = await call(`/api/auth/challenge?address=${account.address}`)
const v = await call('/api/auth/verify', 'POST', { address: account.address, message: ch.data.message, signature: await account.signMessage({ message: ch.data.message }) })
token = v.data.token
console.log('signed in', account.address, 'admin:', v.data.isAdmin)
let agents = (await call('/api/agents')).data.agents ?? []
let agent = agents.find((a: any) => a.name === 'Live Test')
if (!agent) agent = (await call('/api/agents', 'POST', { name: 'Live Test', model: 'qwen/qwen3-8b', systemPrompt: 'You are a careful solver. Use tools.', skills: ['calculator', 'number_theory', 'self_check'], loop: { maxSteps: 6, votes: 1, verifyBeforeSubmit: true } })).data.agent
console.log('agent', agent?.id)
console.log('claim', JSON.stringify((await call('/api/me/wallet/claim', 'POST', {})).data).slice(0, 200))
console.log('wallet', JSON.stringify((await call('/api/me/wallet')).data).slice(0, 300))
const t = await call(`/api/agents/${agent.id}/test-run`, 'POST', { difficulty: 'easy' })
console.log('test-run', t.status, JSON.stringify(t.data).slice(0, 200))
