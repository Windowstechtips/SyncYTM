/**
 * Pure playback maths: no React, no player, no network, so it can be unit tested.
 * Positions are in seconds, timestamps are in milliseconds of the local clock.
 */

/** Longest delivery delay we are willing to believe before ignoring a timestamp. */
const MAX_TRANSIT_MS = 10000

/** Where the room should be at `now`, given an anchor { pos, at }. */
export const positionAt = (anchor, playing, now) => {
    if (!anchor) return 0
    return Math.max(0, anchor.pos + (playing ? (now - anchor.at) / 1000 : 0))
}

/**
 * Pick the local time a remote position refers to. A timestamp that is missing or
 * implausible (unknown clock, bad offset) falls back to the moment of arrival.
 */
export const anchorTime = (localAt, now) => {
    if (localAt === null || localAt === undefined || !Number.isFinite(localAt)) return now
    const age = now - localAt
    if (age < -1000 || age > MAX_TRANSIT_MS) return now
    return Math.min(localAt, now)
}

/**
 * Tell a user dragging the seekbar apart from ordinary playback.
 * Uses elapsed time rather than the gap between two readings, so throttled
 * background tabs and buffering stalls are never mistaken for a seek.
 */
export const isUserSeek = (last, time, now) => {
    if (!last) return false
    const elapsed = Math.max(0, (now - last.at) / 1000)
    return time < last.time - 1 || time > last.time + elapsed + 1.5
}

const BASE_THRESHOLD = 0.2
const MAX_THRESHOLD = 1.5
const HARD_DRIFT = 2
const SETTLE_MS = 2500
const BACKOFF_WINDOW_MS = 45000
const MAX_LEAD = 1.2

/**
 * Decides when a listener should seek to rejoin the room.
 *
 * - small drift must persist over several readings, so jitter never causes a skip
 * - every seek is measured afterwards, and the delay it cost is added to the next one
 * - repeated corrections raise the bar, so a poor connection doesn't stutter forever
 */
export class DriftController {
    constructor() {
        this.lead = 0.25
        this.reset()
    }

    reset() {
        this.history = []
        this.corrections = []
        this.lastCorrection = -Infinity
        this.measuring = false
    }

    clearHistory() {
        this.history = []
    }

    recentCorrections(now) {
        this.corrections = this.corrections.filter(t => now - t < BACKOFF_WINDOW_MS)
        return this.corrections.length
    }

    threshold(now) {
        return Math.min(MAX_THRESHOLD, BASE_THRESHOLD * 1.6 ** Math.max(0, this.recentCorrections(now) - 2))
    }

    /** Record a seek made for sync reasons. Returns the lead to add to its target. */
    noteCorrection(now) {
        this.corrections.push(now)
        this.lastCorrection = now
        this.history = []
        this.measuring = true
        return this.lead
    }

    /**
     * @param {number} drift room position minus our position (positive = we are behind)
     * @returns {boolean} whether to seek now
     */
    shouldCorrect(drift, now) {
        const settle = SETTLE_MS * Math.min(4, Math.max(1, this.recentCorrections(now)))
        const sinceLast = now - this.lastCorrection

        if (this.measuring && sinceLast >= SETTLE_MS / 2) {
            this.measuring = false
            if (Math.abs(drift) < HARD_DRIFT) {
                this.lead = Math.min(MAX_LEAD, Math.max(0, this.lead + drift * 0.8))
            }
        }
        if (sinceLast < settle) return false

        if (Math.abs(drift) >= HARD_DRIFT) return true

        this.history.push(drift)
        if (this.history.length > 4) this.history.shift()
        if (this.history.length < 4) return false

        const limit = this.threshold(now)
        return this.history.every(d => d > limit) || this.history.every(d => d < -limit)
    }
}
