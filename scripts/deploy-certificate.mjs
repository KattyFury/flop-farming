// Owner-only: deploy MathCertificate to Arc Testnet from FLOP_ARENA_VERIFIER_KEY (keys.env) and set the 10/25/100 thresholds.
//   node scripts/deploy-certificate.mjs        (needs `forge build` first and a little testnet USDC on the verifier)
import fs from 'node:fs'
import { createPublicClient, createWalletClient, http, parseAbi } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { arcTestnet } from 'viem/chains'

const KEYS = 'D:/Codes/.secrets/keys.env'
const pk = fs.readFileSync(KEYS, 'utf8').match(/^FLOP_ARENA_VERIFIER_KEY=(\S+)/m)?.[1]
if (!pk) throw new Error('FLOP_ARENA_VERIFIER_KEY missing in keys.env')
const account = privateKeyToAccount(pk)
const art = JSON.parse(fs.readFileSync('contracts/out/MathCertificate.sol/MathCertificate.json', 'utf8'))
const pub = createPublicClient({ chain: arcTestnet, transport: http() })
const wallet = createWalletClient({ account, chain: arcTestnet, transport: http() })
const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode.object, args: [account.address, account.address] })
const rcpt = await pub.waitForTransactionReceipt({ hash })
console.log('deployed', rcpt.contractAddress, 'tx', hash)
const t = await wallet.writeContract({ address: rcpt.contractAddress, abi: parseAbi(['function setThresholds(uint32,uint32,uint32)']), functionName: 'setThresholds', args: [10, 25, 100] })
await pub.waitForTransactionReceipt({ hash: t })
fs.appendFileSync(KEYS, `\nFLOP_ARENA_CERT_ADDRESS=${rcpt.contractAddress}\n`)
console.log('thresholds 10/25/100 set; address saved to keys.env as FLOP_ARENA_CERT_ADDRESS')
