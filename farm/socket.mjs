// Import before @polkadot/api. Its reconnect has no time limit: one connection attempt that never answers
// blocks the provider forever. This socket reports a close after 15 s, so the provider tries again.
const Native = globalThis.WebSocket
globalThis.WebSocket = class WebSocket extends Native {
  constructor(...args) {
    super(...args)
    const timer = setTimeout(() => {
      if (this.readyState === Native.OPEN) return
      this.onclose?.({ code: 1006, reason: 'connection attempt timed out' })
      this.close()
    }, 15_000)
    timer.unref()
    this.addEventListener('open', () => clearTimeout(timer))
  }
}
