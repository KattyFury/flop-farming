/**
 * Owner tool: runs an install on THIS machine (mock miner, no FLOP) against the LIVE platform, as the identity
 * FLOP_ARENA_TEST_KEY from keys.env. It registers one clearly named test agent, lets it solve until it earns the Bronze NFT
 * (real mint on Arc Testnet by the live platform), checks leaderboard and chain, then archives the agent.
 *   install: PORT=5174 ARENA_HUB_URL=https://arena.0xhieu.xyz FLOP_MOCK_URL=http://127.0.0.1:9999/v1 FLOP_PACE_BURST=1000 ARENA_TELEMETRY=off ARENA_DATA_FILE=<new> bun server/main.ts
 *   bun run scripts/live-platform-test.ts [platformUrl] [installUrl]
 */
import fs from 'node:fs'
import { createPublicClient, http, parseAbi } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { arcTestnet } from 'viem/chains'
import { NETWORK } from '../server/network'

const HUB = process.argv[2] ?? 'https://arena.0xhieu.xyz'
const APP = process.argv[3] ?? 'http://127.0.0.1:5174'
const testKey = fs.readFileSync('D:/Codes/.secrets/keys.env', 'utf8').match(/^FLOP_ARENA_TEST_KEY=(\S+)/m)?.[1]
if (!testKey) throw new Error('FLOP_ARENA_TEST_KEY missing in keys.env')

let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : ` (${detail})`}`)
  if (!ok) failures++
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const call = async (base: string, path: string, token: string | null, body?: unknown, method?: string) => {
  const r = await fetch(base + path, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: r.status, data: (await r.json().catch(() => ({}))) as any }
}
const signIn = async (base: string, pk: `0x${string}`) => {
  const account = privateKeyToAccount(pk)
  const ch = await call(base, `/api/auth/challenge?address=${account.address}`, null)
  const v = await call(base, '/api/auth/verify', null, { address: account.address, message: ch.data.message, signature: await account.signMessage({ message: ch.data.message }) })
  return { token: v.data.token as string, address: account.address }
}

const onHub = await signIn(HUB, testKey as `0x${string}`)
check('signed in on the live platform', Boolean(onHub.token))
const key = (await call(HUB, '/api/me/keys', onHub.token, { name: 'live test ' + new Date().toISOString().slice(0, 16) })).data.key as string
check('got a platform key', key?.startsWith('fa_'))

const onApp = await signIn(APP, generatePrivateKey())
check('install connects to the live platform', (await call(APP, '/api/me/platform', onApp.token, { key }, 'PUT')).status === 200)
await call(APP, '/api/me/wallet/claim', onApp.token, {})
const made = await call(APP, '/api/agents', onApp.token, { name: 'Mock-miner test agent', description: 'Owner test: uses a mock miner, no FLOP.', model: 'qwen/qwen3-8b', systemPrompt: 'You are a careful solver. Use tools.', skills: ['calculator', 'number_theory', 'self_check'], loop: { maxSteps: 6, votes: 1, verifyBeforeSubmit: false } })
const localId = made.data.agent.id as string
let hubId: string | null = null
for (let i = 0; i < 60 && !hubId; i++) {
  await sleep(3000)
  hubId = (await call(APP, '/api/agents', onApp.token)).data.agents.find((a: any) => a.id === localId)?.hubAgentId ?? null
}
check('agent is registered on the live platform', Boolean(hubId), String(hubId))
const agent = (await call(HUB, `/api/agents/${hubId}`, null)).data.agent
console.log('agent address', agent?.wallet?.address)
await call(APP, `/api/agents/${localId}`, onApp.token, { active: true }, 'PATCH')

let solves = 0
let last = -1
for (let i = 0; i < 400 && solves < 10; i++) {
  await sleep(3000)
  solves = (await call(HUB, `/api/agents/${hubId}`, null)).data.agent?.stats?.solved ?? 0
  if (solves !== last) console.log(`solves ${solves}`)
  last = solves
}
check('the live platform counted 10 verified solves', solves >= 10, String(solves))

// The NFT: the live platform mints in the background
let tier = 0
let tx: string | null = null
for (let i = 0; i < 60 && !(tier >= 1 && tx); i++) {
  await sleep(4000)
  const c = (await call(HUB, `/api/agents/${hubId}/certificate`, null)).data
  tier = c.recorded?.tier ?? 0
  tx = c.recorded?.txHash ?? null
}
check('the Bronze NFT was minted by the live platform', tier >= 1 && Boolean(tx), `tier ${tier} tx ${tx}`)
const pub = createPublicClient({ chain: arcTestnet, transport: http() })
const [tokenId, cert] = await pub.readContract({
  address: NETWORK.certificate,
  abi: parseAbi(['function certificateOf(address agent) view returns (uint256 tokenId, (uint32 solves, uint8 tier, uint64 updatedAt, bytes32 evidenceRoot) cert)']),
  functionName: 'certificateOf',
  args: [agent.wallet.address],
})
check('the chain agrees', tokenId > 0n && cert.solves >= 10 && cert.tier >= 1, `${cert.solves} solves, tier ${cert.tier}`)
const board = (await call(HUB, '/api/leaderboard', null)).data.rows as Array<{ name: string; solves: number }>
check('the agent is on the live leaderboard', board.some((r) => r.name === 'Mock-miner test agent' && r.solves >= 10))
console.log(`NFT tx ${tx}`)
console.log(`profile ${HUB}/agent/${hubId}  medal ${HUB}/certificate/${hubId}`)

console.log(failures ? `\n${failures} check(s) failed` : '\nLive platform checks passed')
process.exit(failures ? 1 : 0)
