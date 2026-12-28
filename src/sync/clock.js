/**
 * Estimates how far the host's clock is from ours (NTP style).
 *
 * Comparing Date.now() between two computers is only valid once this offset is
 * removed: machines are routinely seconds apart, which used to show up as
 * constant false "drift" and endless seeking.
 */
const MAX_RTT_MS = 5000
const MAX_AGE_MS = 3 * 60 * 1000
const MAX_SAMPLES = 10

export class ClockSync {
    constructor() {
        this.reset()
    }

    reset() {
        this.samples = []
        this.offset = 0
        this.rtt = null
    }

    get ready() {
        return this.samples.length > 0
    }

    /**
     * @param {number} sentAt     our clock when the request left
     * @param {number} hostAt     host clock when it answered
     * @param {number} receivedAt our clock when the answer arrived
     */
    addSample(sentAt, hostAt, receivedAt) {
        const rtt = receivedAt - sentAt
        if (!Number.isFinite(rtt) || !Number.isFinite(hostAt) || rtt < 0 || rtt > MAX_RTT_MS) return false

        this.samples.push({ rtt, offset: hostAt - (sentAt + receivedAt) / 2, at: receivedAt })
        this.samples = this.samples.filter(s => receivedAt - s.at < MAX_AGE_MS).slice(-MAX_SAMPLES)

        // The quickest round trip has the least room for asymmetric delay, so trust it most.
        const best = this.samples.reduce((a, b) => (b.rtt <= a.rtt ? b : a))
        this.offset = best.offset
        this.rtt = best.rtt
        return true
    }

    /** Convert a host timestamp to our clock, or null when we can't yet. */
    toLocal(hostAt) {
        if (!this.ready || !Number.isFinite(hostAt)) return null
        return hostAt - this.offset
    }

    /** Convert one of our timestamps to the host's clock, or null when we can't yet. */
    toHost(localAt) {
        return this.ready ? localAt + this.offset : null
    }
}
