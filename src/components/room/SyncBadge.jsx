import React from 'react'
import { useStore } from '../../sync/store'

const LABELS = {
    idle: 'Nothing playing',
    host: 'You set the time',
    synced: 'In sync',
    adjusting: 'Catching up',
    waiting: 'Waiting for playback',
    paused: 'Paused together',
    blocked: 'Sound is blocked',
    detached: 'Paused for you only'
}
const GOOD = new Set(['host', 'synced', 'paused'])

/**
 * The logo's two play triangles, used as an instrument: the outline is the room, the solid
 * one is you. They sit apart while you're off and close up as you come into sync.
 */
export default function SyncBadge({ store, connection, isResyncing, onResync }) {
    const { health, drift, rtt } = useStore(store)
    const offline = connection !== 'live'
    const tone = offline ? 'is-off' : GOOD.has(health) ? 'is-good' : health === 'idle' ? 'is-idle' : 'is-off'

    const label = offline ? (connection === 'connecting' ? 'Connecting' : 'Reconnecting')
        : isResyncing ? 'Syncing' : LABELS[health]

    const gap = offline ? -7
        : health === 'host' || health === 'paused' || health === 'idle' ? 0
            : drift === null ? -5
                : Math.max(-7, Math.min(7, -drift * 6))

    const details = [
        drift !== null && health !== 'host' && `${Math.abs(Math.round(drift * 1000))} ms ${drift >= 0 ? 'behind' : 'ahead of'} the room`,
        rtt !== null && `${Math.round(rtt)} ms to the host and back`
    ].filter(Boolean).join(', ')

    return (
        <button
            type="button"
            className={`sync-badge ${tone}`}
            onClick={onResync}
            disabled={offline || isResyncing}
            title={`${details || label}. Click to sync now.`}
        >
            <svg viewBox="-9 0 38 20" width="34" height="18" aria-hidden="true">
                <path d="M4 3 L16 10 L4 17 Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" opacity="0.6" />
                <path className="sync-you" d="M4 3 L16 10 L4 17 Z" fill="currentColor" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" style={{ transform: `translateX(${gap}px)` }} />
            </svg>
            <span>{label}</span>
        </button>
    )
}
