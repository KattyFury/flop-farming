// FLOP testnet: faucet -> buy compute -> use it -> Agent vouchers, on one wallet.
//   node farm.mjs status
//   node farm.mjs claim
//   node farm.mjs refill   (claim unless the wallet holds the reserve)
//   node farm.mjs recover
//   node farm.mjs run [--sessions N] [--blocks N] [--max-flop 1.3] [--max-fee-x 120] [--quote]
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import './socket.mjs'
import { computeChannel as cc, d10AgentClaimMessage } from '@flop-labs/sdk'
import { ApiPromise, WsProvider } from '@polkadot/api'
import { Keyring } from '@polkadot/keyring'
import { cryptoWaitReady } from '@polkadot/util-crypto'

const HERE = dirname(fileURLToPath(import.meta.url))
const KEYS = process.env.FLOP_KEYS_FILE ?? join(HERE, '../../.secrets/keys.env')
const STATE = join(HERE, '.state')
const OUT = join(HERE, 'out')
const RPC = 'wss://testnet.flop.network'
const GENESIS = '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800'
const GATEWAY = 'https://gateway.testnet.flop.network'
const FAUCET = 'https://faucet.flop.network/v1/testnet/agent-claims'
const INDEXER = 'https://flop.mintfleet.app'
const EXPLORER = 'https://testnet.flopscan.io'
const DOCS = 'https://docs.flop.network/llms-full.txt'
const VOUCHER = '0x9eeb574d95c5fec6786b691f65a4b78ca519c5241883113a15418f44f7f076ee'
const MODEL = 'qwen/qwen3-14b'
const TARIFF = 2e-8 // vouchers per verified G_n
const SLICE = 120_000 // characters of documentation per turn, inside the 40k-token context
const MAX_TOKENS = 1500
const TURN_SECONDS = 600
const MARGIN_BLOCKS = 320 // left at the end of a window: one turn timeout (2 s blocks) plus the settlement

const atoms = (flop) => BigInt(Math.round(flop * 1e6)) * 10n ** 12n
const flop = (a) => Number(a) / 1e18
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const json = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(30_000) })
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`)
  return r.json()
}

async function wallet() {
  await cryptoWaitReady()
  const m = readFileSync(KEYS, 'utf8').match(/^FLOP_FARMING_MNEMONIC="?([^"\r\n]+)/m)
  if (!m) throw new Error(`FLOP_FARMING_MNEMONIC is not in ${KEYS}`)
  return new Keyring({ type: 'sr25519' }).addFromUri(m[1].trim())
}

const within = (promise, ms, what) => {
  let timer
  return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`${what}: connection timed out`)), ms) })]).finally(() => clearTimeout(timer))
}

// The public RPC drops its socket or leaves a call unanswered now and then. Reads are retried; a transaction is never sent twice.
function provider() {
  const ws = new WsProvider(RPC)
  const send = ws.send.bind(ws)
  ws.send = async (method, ...rest) => {
    for (let attempt = 0; ; attempt++) {
      for (let i = 0; i < 120 && !ws.isConnected; i++) await sleep(500)
      if (method.startsWith('author_')) return send(method, ...rest)
      try {
        return await within(send(method, ...rest), 8_000 * (attempt + 1), method) // answers normally take 0.1 s
      } catch (error) {
        if (attempt >= 5 || !/connect|closure|no response/i.test(error?.message ?? '')) throw error
        await sleep(1000)
      }
    }
  }
  return ws
}

async function connect() {
  let api
  for (let attempt = 1; !api; attempt++) {
    const ws = provider()
    try {
      api = await within(ApiPromise.create({ provider: ws, noInitWarn: true }), 60_000, RPC)
    } catch (error) {
      await ws.disconnect().catch(() => {})
      if (attempt >= 5) throw error
      log('reconnecting:', error?.message ?? error)
    }
  }
  if (api.genesisHash.toHex() !== GENESIS) throw new Error('not FLOP Testnet')
  return api
}

async function balances(api, address) {
  const at = await api.at(await api.rpc.chain.getFinalizedHead())
  const [a, v] = await Promise.all([at.query.system.account(address), at.query.assets.account(VOUCHER, address)])
  return { free: flop(a.data.free.toBigInt()), locked: flop(a.data.reserved.toBigInt()), vouchers: v.isSome ? flop(v.unwrap().balance.toBigInt()) : 0 }
}

const show = (b) => `${b.free.toFixed(4)} FLOP free, ${b.locked.toFixed(4)} locked, ${b.vouchers.toFixed(6)} Agent vouchers`

// The faucet reconciles a claim by its nonce, so an unfinished claim always reuses the saved one. A claim that gets past
// the busy front door is answered with a receipt; the grant is then followed by that receipt. The status page can fail for
// one receipt for days (2026-12-27: 502 for 25 h), so after each such failure the same nonce is sent again as well.
// Not the SDK's claim: it drops the receipt at the first gateway error, and getting in again can take many hours.
const CLAIM = join(STATE, 'claim.json')
async function claim(pair) {
  mkdirSync(STATE, { recursive: true })
  const save = (c) => {
    writeFileSync(`${CLAIM}.tmp`, JSON.stringify(c))
    renameSync(`${CLAIM}.tmp`, CLAIM)
    return c
  }
  let c = existsSync(CLAIM) ? JSON.parse(readFileSync(CLAIM, 'utf8')) : save({ nonce: String(Date.now()) })
  const said = {}
  const say = (kind, text) => { // a busy faucet answers the same for hours
    const s = said[kind] ??= { times: 0 }
    if (text !== s.last || ++s.times % 100 === 0) log('faucet:', kind, text)
    if (text !== s.last) said[kind] = { last: text, times: 0 }
  }
  for (let ask = !c.receipt; ;) { // ask = send the nonce, otherwise follow the receipt
    let status = 0, body = {}, wait
    try {
      const signature = '0x' + Buffer.from(pair.sign(d10AgentClaimMessage(pair.address, c.nonce))).toString('hex')
      const r = !ask
        ? await fetch(`${FAUCET}/status`, { redirect: 'error', cache: 'no-store', headers: { authorization: `Bearer ${c.receipt}` }, signal: AbortSignal.timeout(60_000) })
        : await fetch(FAUCET, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(120_000),
          body: JSON.stringify({ address: pair.address, nonce: c.nonce, signature, async: true }) })
      status = r.status
      wait = Number(r.headers.get('retry-after')) || undefined
      body = (await r.json().catch(() => null)) ?? {} // a gateway error page is not JSON
    } catch (error) {
      body = { error: error?.message }
    }
    if (status === 200 && body.success === true && body.amount > 0 && /^0x[0-9a-f]{64}$/i.test(body.txHash) && (ask || ['included', 'finalized'].includes(body.status))) {
      log('faucet: paid', body.amount, 'FLOP', body.txHash)
      return rmSync(CLAIM)
    }
    say(ask ? 'claim' : 'receipt', `${status} ${body.status ?? body.reason ?? ''} ${body.error ?? ''}`)
    const no = status >= 400 && status < 500 && ![408, 425, 429].includes(status)
    if (ask && status === 202 && /^0x[0-9a-f]{32}$/.test(body.receipt)) c = save({ nonce: c.nonce, receipt: body.receipt })
    else if (!ask && status === 202 && c.refused) c = save({ nonce: c.nonce, receipt: c.receipt }) // still alive: forget the refusal
    else if (!ask && no) c = save({ nonce: c.nonce }) // the faucet no longer takes this receipt: ask by nonce again
    else if (no && c.receipt && !(Date.now() - c.refused > 86_400_000)) { // may be the daily cap, not the end of this grant: believe it after a day
      if (!c.refused) c = save({ ...c, refused: Date.now() })
    } else if (no || (status === 502 && body.reason === 'transfer_failed') || (ask && body.reason === 'transfer_preparation_failed')) {
      rmSync(CLAIM)
      throw new Error('the faucet refused this claim')
    }
    const failed = !ask && status !== 202
    ask = !c.receipt || failed
    if (failed && ![429, 503].includes(status)) wait = 10 // the status page is down, the claim page is not
    await sleep((Math.max(wait ?? 30, 10) + Math.random() * 5) * 1000) // 10 s is the faucet's own limit per client
  }
}

// The faucet can be closed for hours, so take every grant the sessions have earned, up to a reserve of about a day of farming.
// Its own process: it only signs claim messages, never a transaction, so it is safe next to a session.
const RESERVE = 50
async function refill(api, pair) {
  if ((await balances(api, pair.address)).free < RESERVE) await claim(pair) // refused = nothing paid to a miner since the last grant, or the daily cap
}

// A transaction without a tip expires unsent, but a bigger one buys nothing: measured 2026-12-28 on 1,300 finished opens,
// 0.06 and 0.6 FLOP both landed about 55-60% of the time.
const TIP = 0.1

// The SDK has no tip option, so the tip is added where polkadot.js signs. Its optional `walletEvidence` accounting
// freezes the journal on any tip, so the farm leaves that off; transactions are still reconciled by finalized outcome.
const tipping = new WeakSet()
let stale = false // the last open was not sent: its offer was too old
function chainSubmitter(api) {
  const tx = Object.getPrototypeOf(api.tx.system.remark('0x'))
  if (!tipping.has(tx)) {
    tipping.add(tx)
    const { signAsync, signAndSend } = tx
    const tipped = async (call, options) => {
      // The chain takes an open only in the last block of its era (765 of 765 measured). The SDK signs for 64 blocks, but an
      // offer has ~40 left, and an open that lands after the offer expired fails and still costs the fee. With 16 blocks it
      // lands within 30 seconds or drops out of the pool for free.
      const offer = call.method.section === 'computeChannel' && /^openChannelWith/.test(call.method.method) && call.method.args[0]
      if (!offer) return { ...options, tip: atoms(TIP) }
      const birth = (await api.rpc.chain.getHeader(options.blockHash)).number.toNumber()
      const left = Number(offer.expiry.toString()) - birth
      if (!(left >= 16)) {
        stale = true
        throw new Error(`the offer has only ${left} blocks left, not sent`)
      }
      return { ...options, era: api.registry.createType('ExtrinsicEra', { current: birth, period: 16 }), tip: atoms(TIP) }
    }
    tx.signAsync = async function (signer, options) { return signAsync.call(this, signer, await tipped(this, options)) }
    tx.signAndSend = async function (signer, options, callback) {
      return typeof options === 'function' ? signAndSend.call(this, signer, await tipped(this, {}), options) : signAndSend.call(this, signer, await tipped(this, options), callback)
    }
  }
  return new cc.FlopChainSubmitter(api, pair, true)
}

// The model's catalog entry: its identity (the SDK checks it on chain before every open) and G_n price, the same for all
// miners. The gateway is slow and sometimes empty, so it is read once a day and the saved copy is used when that fails.
const CATALOG = join(STATE, 'catalog.json')
async function catalogEntry(maxAge = 86_400_000) {
  const check = (entry) => cc.directModelFromCatalog(entry, entry['x-flop'].price_sources[0].miner_address) // throws when something is missing
  let saved = null
  try {
    saved = JSON.parse(readFileSync(CATALOG, 'utf8'))
    check(saved.entry)
  } catch {
    saved = null // not there yet, or damaged: read it again
  }
  if (saved && Date.now() - saved.at < maxAge) return saved.entry
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(`${GATEWAY}/v1/models/${MODEL}`, { signal: AbortSignal.timeout(60_000) })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const entry = (await r.json()).data
      check(entry)
      mkdirSync(STATE, { recursive: true })
      writeFileSync(`${CATALOG}.tmp`, JSON.stringify({ at: Date.now(), entry }))
      renameSync(`${CATALOG}.tmp`, CATALOG)
      return entry
    } catch (error) {
      log('catalog:', error?.message ?? error)
      if (saved) return saved.entry
      if (attempt === 10) throw error
      await sleep(10_000)
    }
  }
}

// Vouchers of one channel are capped by the miner's rate x window, so rank by that, then by settle record.
const history = new Map()
async function rankMiners(api, maxFlop) {
  const [{ data }, head] = await Promise.all([json(`${INDEXER}/api/session-offers?limit=100`), api.rpc.chain.getHeader()])
  // An offer is signed for ~50 blocks and the SDK refuses one with 30 or fewer left; one that
  // expires while the open is on its way still costs the fee (~1.17 FLOP), so leave room for the opening (~6 blocks to sign, 16 to land). The listing also shows used ones.
  const fresh = data.filter((x) => x.model_slug === MODEL && x.endpoint && Number(x.offer.minEscrow) / 1e18 <= maxFlop && Number(x.offer.expiry) - head.number.toNumber() >= 38)
  const used = await Promise.all(fresh.map((x) => api.query.computeChannel.usedOfferNonces(x.offer.miner, x.offer.nonce)))
  const offers = fresh.filter((x, i) => used[i].isNone)
  const rows = await Promise.all(offers.map(async (x) => {
    if (!history.has(x.offer.miner)) history.set(x.offer.miner, (await json(`${EXPLORER}/api/compute-channels?limit=100&miner=${x.offer.miner}`)).data)
    const past = history.get(x.offer.miner)
    const count = (s) => past.filter((c) => c.status === s).length
    const settled = count('settled')
    return {
      miner: x.offer.miner, endpoint: x.endpoint, expiry: Number(x.offer.expiry), window: Number(x.offer.maxDuration), escrow: Number(x.offer.minEscrow) / 1e18,
      rate: past[0]?.capGflopsPerSec ?? 0, settled, reliable: settled >= 10 && count('timedout') <= settled * 0.25,
    }
  }))
  return rows.filter((r) => r.reliable && r.rate > 0).sort((a, b) => b.rate * b.window - a.rate * a.window)
}

// Offers go stale within seconds, so look often and open at once. A session costs about the same with any miner, so wait up to
// 20 minutes for one worth GOOD vouchers or more, then up to 10 more for any reliable one.
const GOOD = 0.3
async function pickMiner(api, maxFlop) {
  const entry = await catalogEntry()
  const identity = await identityFor(api, entry)
  for (const end = Date.now() + 20 * 60_000; ;) {
    const late = Date.now() > end + 10 * 60_000
    try {
      const miners = await rankMiners(api, maxFlop)
      // A slow look can leave an offer too old, so compare with the chain again.
      const head = miners.length ? (await api.rpc.chain.getHeader()).number.toNumber() : 0
      const pick = miners.find((m) => m.expiry - head >= 36 && (Date.now() > end || m.rate * m.window * TARIFF >= GOOD))
      if (pick) return { ...pick, entry, identity }
      if (late) {
        log(`no reliable ${MODEL} miner takes ${maxFlop} FLOP or less right now`)
        process.exit() // nothing was spent, so this is not a failure that makes loop.sh pause longer
      }
    } catch (error) {
      if (late) throw error
    }
    await sleep(4000)
  }
}

async function docSlices() {
  const text = await (await fetch(DOCS, { signal: AbortSignal.timeout(30_000) })).text()
  const out = []
  for (let i = 0; i < text.length; i += SLICE) out.push(text.slice(i, i + SLICE))
  return out
}

const question = (slice, n) => ({
  version: cc.CHAT_TURN_VERSION,
  model: MODEL,
  max_tokens: MAX_TOKENS,
  messages: [
    { role: 'system', content: 'You write a FAQ for new FLOP Network users. Use only the documentation given. Plain words, exact numbers.' },
    { role: 'user', content: `${slice}\n\n---\nWrite FAQ part ${n}: five questions a new user would ask about the documentation above, each with a short answer. Pick topics that differ from the earlier parts. /no_think` },
  ],
})

async function identityFor(api, entry) {
  const identity = cc.directIdentityFromCatalog(entry)
  const root = await (await api.at(await api.rpc.chain.getFinalizedHead())).query.modelRegistry.measuredRoots(identity.modelHash, 'BF16')
  if (!root.isSome) throw new Error('the model has no measured root on chain')
  return { ...identity, measuredRoot: root.unwrap().toU8a(true) }
}

// Turn receipts are verified before they are acknowledged, so a gateway error on the acknowledgement is only a
// delivery problem: send the same signed bytes again instead of losing the channel.
const ACK = /\/session\/(ack|checkpoint)\b/
async function fetchImpl(url, init) {
  for (let tries = 1; ; tries++) {
    const r = await fetch(url, init)
    if (![502, 503, 504].includes(r.status) || !ACK.test(String(url)) || tries === 6) return r
    await r.body?.cancel()
    await sleep(tries * 3000)
  }
}

const runtime = (api, miner, endpoint) => cc.createLongSessionRuntime({ api, fetchImpl, miner, endpoint, indexerUrl: INDEXER, turnTimeoutSeconds: TURN_SECONDS })
const ENDPOINTS = join(STATE, 'endpoints.json') // miners with a full book leave the listing, so remember where they are
const endpoints = () => (existsSync(ENDPOINTS) ? JSON.parse(readFileSync(ENDPOINTS, 'utf8')) : {})
const capOf = (c) => (c.snapshotCap === null || c.currentCap === null ? 0n : c.snapshotCap < c.currentCap ? c.snapshotCap : c.currentCap)

// Close a channel this process lost, with the last verified claim in the journal. Same close as LongSession.close().
async function settle(api, record) {
  const endpoint = endpoints()[record.miner]
  if (!endpoint) throw new Error('the endpoint of this miner was not saved')
  const rt = await runtime(api, record.miner, endpoint)
  const id = Buffer.from(record.channel.slice(2), 'hex')
  const claim = cc.decodeJournalValue(record.claim)
  const { block, channel } = await rt.channel(id)
  const cap = capOf(channel)
  if (claim.aggregateGn > cap * (block - channel.authoredOpenedAt)) throw new Error('the rate cap does not cover the verified work yet; run recover again later')
  const identity = await identityFor(api, await catalogEntry(Infinity)) // the model's identity does not change; its root is read on chain
  const key = cc.SessionKey.fromSeed(Buffer.from(record.sessionSeed.slice(2), 'hex'))
  const info = await rt.infoProof(channel.enclaveKey, identity)
  const withKey = (input, init) => {
    const headers = new Headers(init?.headers)
    headers.set('x-flop-session-key', '0x' + Buffer.from(info.enclaveKey).toString('hex'))
    return fetch(input, { ...init, headers })
  }
  const signed = await cc.channelSessionAuth(endpoint, id, key, info, withKey, AbortSignal.timeout(30_000))
  const payable = channel.escrow
  const agentReceiptSig = key.sign(cc.receiptMessage(id, claim.finalRoot, claim.aggregateGn, payable))
  try {
    await cc.notifyMinerClose(endpoint, { channelId: id, finalRoot: claim.finalRoot, aggregateGn: claim.aggregateGn, payable, agentReceiptSig,
      claimedMeasuredRoot: identity.measuredRoot, transcriptRef: null }, {}, AbortSignal.timeout(60_000), signed, withKey)
  } catch (error) {
    log('close request:', error?.message ?? error) // a timeout is normal: the miner answers after it settled
  }
  for (let i = 0; i < 100; i++) {
    if ((await rt.channel(id)).channel?.state === 'Closed') return log(`settled channel ${record.channel}`)
    await sleep(6000)
  }
  throw new Error('the miner has not settled yet')
}

// Finish channels no process holds: settle the verified work while the window is open, take the refund after it.
async function recover(api, pair) {
  const submitter = chainSubmitter(api)
  const journal = new cc.FileSpendJournal(join(STATE, 'journal'), GENESIS, pair.address)
  log('checking earlier channels')
  await journal.acquire()
  try {
    const reader = cc.createJournalChainReader(api)
    let report = await cc.reconcileSpendJournal(journal, reader)
    for (const c of report.channels.filter((x) => x.state === 'orphaned')) {
      const { block, channel } = await reader.channel(Buffer.from(c.channel.slice(2), 'hex'))
      if (channel?.state !== 'Open') continue
      const end = channel.openedAt + channel.maxDuration
      if (block > end) {
        // A refund that was sent but not seen final may still land: its era is over well within 10 minutes.
        const sent = join(STATE, `refund-${c.channel}`)
        if (existsSync(sent) && Date.now() - Number(readFileSync(sent, 'utf8')) < 600_000) {
          log(`refund of ${c.channel} was sent less than 10 minutes ago; run recover again later`)
          continue
        }
        writeFileSync(sent, String(Date.now()))
        await new cc.ComputeChannelChainClient(submitter).timeout(Buffer.from(c.channel.slice(2), 'hex'))
        log(`refunded channel ${c.channel}`)
        continue
      }
      // After a failed or interrupted turn the miner may have cheated, so it is not paid: that channel waits for its refund.
      // A 5xx is no such sign: the miner's server refused or was down, and every turn in the claim was verified before it.
      const cut = Object.values(journal.state().requests).some((r) => r.status === 'pending' && r.channel === c.channel)
      const failed = /^(turn failed|top-up failed)/.test(c.note ?? '') && !/^turn failed: https:\S+\/session\/(turn|ack|checkpoint) → 5\d\d/.test(c.note)
      if (c.claim && !cut && !failed) {
        try {
          await settle(api, c)
          continue
        } catch (error) {
          log(`channel ${c.channel} not settled: ${error?.message ?? error}`)
        }
      }
      log(`channel ${c.channel} is open; its refund opens at block ${end} (now ${block})`)
    }
    report = await cc.reconcileSpendJournal(journal, reader)
    if (report.unresolved.length) throw new Error(`unresolved transactions, nothing bought: ${report.unresolved.join(' ')}`)
    return journal.budgetDebit() // the figure the SDK compares with budgetPlanck
  } finally {
    await journal.release()
  }
}

async function session(api, pair, opts, spent) {
  const maxFlop = Number(opts['max-flop'])
  const [slices, before] = await Promise.all([docSlices(), balances(api, pair.address)])
  const pick = await pickMiner(api, maxFlop)
  const model = { ...cc.directModelFromCatalog(pick.entry, pick.entry['x-flop'].price_sources[0].miner_address), identity: pick.identity }

  const blocks = Math.min(Number(opts.blocks ?? pick.window), pick.window - MARGIN_BLOCKS)
  const fee = Number((await api.query.transactionPayment.nextFeeMultiplier()).toBigInt()) / 1e18
  log(`wallet ${pair.address}: ${show(before)}`)
  log(`miner ${pick.endpoint}: escrow from ${pick.escrow} FLOP, ${pick.settled}/100 recent channels settled, fee x${fee}`)
  log(`plan: ${blocks} blocks (~${Math.round(blocks * 2 / 60)} min), at most ${Math.min(pick.rate * blocks * TARIFF, pick.escrow).toFixed(3)} vouchers`)
  if (opts.quote) return true

  const submitter = chainSubmitter(api)
  const journal = new cc.FileSpendJournal(join(STATE, 'journal'), GENESIS, pair.address)
  const rt = await runtime(api, pick.miner, pick.endpoint)
  writeFileSync(ENDPOINTS, JSON.stringify({ ...endpoints(), [pick.miner]: pick.endpoint }, null, 2))
  let opens = 0
  stale = false
  const live = await cc.LongSession.open({
    api, submitter, journal, runtime: rt, miner: pick.miner, endpoint: pick.endpoint, indexerUrl: INDEXER, modelIdentity: model.identity,
    windowSeconds: pick.window * 2, minOfferWindowSeconds: TURN_SECONDS * 2, maxLockSeconds: 4 * 3600,
    maxChannelPlanck: atoms(maxFlop), budgetPlanck: spent + atoms(maxFlop), topUpPlanck: 'required',
    // One session buys one channel; the SDK would otherwise roll over to a new one by itself.
    beforeSpend: async (kind) => { if (kind === 'open' && opens++) throw new Error('this session already bought its channel') },
    maxFeeMultiplierRaw: BigInt(Math.round(Number(opts['max-fee-x']))) * 10n ** 18n,
    maxTurns: 1024, turnTimeoutSeconds: TURN_SECONDS,
    worstCaseTurnGn: (e) => cc.worstCaseTurnGn(model.price, model.contextLength, e),
  })
  mkdirSync(OUT, { recursive: true })
  const run = new Date().toISOString().replace(/[:.]/g, '-')
  const stop = Date.now() + (blocks * 2 + 900) * 1000 // also ends when finality freezes and blocks stop counting
  let gn = 0n, id, lost = false
  try {
    for (let n = 1; ; n++) {
      const envelope = question(slices[(n - 1) % slices.length], n)
      if (id) {
        // A close only pays work the channel's rate cap covers for the blocks elapsed, so stay in step with it.
        const { block, channel } = await rt.channel(id)
        const cap = channel?.state === 'Open' ? capOf(channel) : 0n
        const elapsed = block - channel.authoredOpenedAt
        const limit = cap * channel.maxDuration
        const paid = channel.escrow * 50_000_000n / 10n ** 18n // G_n the escrow covers at the voucher tariff
        const worst = cc.worstCaseTurnGn(model.price, model.contextLength, envelope)
        if (Date.now() > stop || elapsed >= BigInt(blocks) || gn + worst > (limit < paid ? limit : paid)) break
        if (gn > cap * elapsed) {
          n--
          await sleep(6000)
          continue
        }
      }
      // A failed turn is never sent again: it ends the session.
      const r = await live.turn(envelope, { requestId: `${run}-${n}` })
      if (!id) log(`opened channel ${r.channelId}`)
      id = Buffer.from(r.channelId.slice(2), 'hex')
      gn += r.receipt.gN
      appendFileSync(join(OUT, `${run}.md`), `${new TextDecoder().decode(r.receipt.output)}\n\n`)
      log(`turn ${n}: ${r.receipt.promptTokens} + ${r.receipt.completionTokens} tokens, ${r.receipt.gN} G_n, tariff so far ${(Number(gn) * TARIFF).toFixed(4)}`)
    }
  } catch (error) {
    log('turn failed:', error?.message ?? error)
  } finally {
    log('closing: the miner settles on chain, this can take minutes')
    const report = await live.close()
    lost = report.channels.some((x) => x.state !== 'closed')
  }
  if (!opens || stale) return false // the offer was gone before anything was bought
  if (lost) await recover(api, pair)
  const after = await balances(api, pair.address)
  log(`after: ${show(after)}`)
  log(`earned ${(after.vouchers - before.vouchers).toFixed(6)} vouchers for ${(before.free + before.locked - after.free - after.locked).toFixed(4)} FLOP`)
  if (!(after.vouchers > before.vouchers)) throw new Error('no vouchers were minted by this session')
  return true
}

const { positionals: [command = 'status'], values: opts } = parseArgs({
  allowPositionals: true,
  options: {
    sessions: { type: 'string', default: '1' }, blocks: { type: 'string' }, 'max-flop': { type: 'string', default: '1.3' },
    'max-fee-x': { type: 'string', default: '120' }, quote: { type: 'boolean', default: false },
  },
})
const pair = await wallet()
const api = await connect()
try {
  if (command === 'status') log(pair.address, show(await balances(api, pair.address)))
  else if (command === 'claim') await claim(pair)
  else if (command === 'refill') await refill(api, pair)
  else if (command === 'recover') {
    await recover(api, pair)
    log(show(await balances(api, pair.address)))
  } else if (command === 'run') {
    for (let i = 0; i < Number(opts.sessions); i++) {
      // Escrow plus the opening fee (1.17 FLOP at x100) and tip must fit; otherwise wait for `refill`.
      const spent = opts.quote ? 0n : await recover(api, pair)
      const need = Number(opts['max-flop']) + 0.0117 * Number(opts['max-fee-x']) + TIP
      const enough = async () => opts.quote || (await balances(api, pair.address)).free >= need
      if (!(await enough())) {
        log(`waiting for ${need} FLOP`)
        const end = Date.now() + 30 * 60_000
        while (!(await enough())) {
          if (Date.now() > end) process.exit() // start over: an old channel may be ready for its refund
          await sleep(30_000)
        }
      }
      for (let tries = 1; !(await session(api, pair, opts, spent)); tries++) {
        if (tries === 40) throw new Error('no miner offer lasted long enough to open a channel')
        await sleep(5000)
      }
    }
  } else throw new Error(`unknown command ${command}`)
} finally {
  await api.disconnect()
}
