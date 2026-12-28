import React, { useEffect, useRef, useState } from 'react'
import { Pause, Play, SkipBack, SkipForward, Volume2, VolumeX } from 'lucide-react'

const formatTime = (seconds) => {
    const s = Math.max(0, Math.floor(seconds || 0))
    const h = Math.floor(s / 3600)
    const mm = Math.floor((s % 3600) / 60)
    const ss = String(s % 60).padStart(2, '0')
    return h ? `${h}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`
}

function SeekBar({ sync }) {
    const [time, setTime] = useState(0)
    const [dragging, setDragging] = useState(null)
    const getTime = useRef(sync.getTime)
    getTime.current = sync.getTime

    // The clock lives here so the rest of the room doesn't re-render four times a second.
    useEffect(() => {
        const update = () => setTime(getTime.current())
        update()
        const timer = setInterval(update, 250)
        return () => clearInterval(timer)
    }, [sync.currentVideo?.queueItemId])

    const total = sync.duration || 0
    const shown = Math.min(dragging ?? time, total || Infinity)

    const finish = () => {
        if (dragging === null) return
        sync.seek(dragging)
        setTime(dragging)
        setDragging(null)
    }

    return (
        <div className="seek">
            <span>{formatTime(shown)}</span>
            <input
                type="range" className="slider" min={0} max={total || 1} step={0.5}
                value={total ? shown : 0}
                disabled={!sync.canControl || !total}
                aria-label="Position in song"
                aria-valuetext={`${formatTime(shown)} of ${formatTime(total)}`}
                style={{ '--fill': `${total ? (shown / total) * 100 : 0}%` }}
                onChange={e => setDragging(Number(e.target.value))}
                onPointerUp={finish} onKeyUp={finish} onBlur={finish}
            />
            <span>{formatTime(total)}</span>
        </div>
    )
}

export default function NowPlaying({ sync, volume, muted, onVolume, onToggleMute }) {
    const { currentVideo, isPlaying, canControl, locallyPaused } = sync
    const playingHere = isPlaying && !locallyPaused
    const silent = muted || volume === 0

    const playLabel = locallyPaused ? 'Rejoin the room'
        : canControl ? (isPlaying ? 'Pause for everyone' : 'Play for everyone')
            : 'Pause for you only'

    return (
        <section className="now-playing" aria-label="Now playing">
            <div className="np-top">
                {currentVideo && <img className="np-art" src={currentVideo.thumbnail} alt="" />}
                <div className="np-title">
                    <h2 title={currentVideo?.title}>{currentVideo?.title || 'Nothing playing yet'}</h2>
                    <p>{currentVideo?.channel || (!canControl ? 'Request a song to get started' : sync.queue.length ? 'Press play to start the queue' : 'Add a song to get started')}</p>
                </div>
                <div className="np-controls">
                    {canControl && (
                        <button className="icon-btn" onClick={sync.previous} disabled={!currentVideo} aria-label="Previous song"><SkipBack size={22} fill="currentColor" /></button>
                    )}
                    <button
                        className="play-btn" onClick={sync.togglePlay}
                        disabled={canControl ? !currentVideo && sync.queue.length === 0 : !currentVideo || !isPlaying}
                        aria-label={playLabel} title={playLabel}
                    >
                        {playingHere ? <Pause size={24} fill="currentColor" /> : <Play size={24} fill="currentColor" style={{ marginLeft: 3 }} />}
                    </button>
                    {canControl && (
                        <button className="icon-btn" onClick={sync.next} disabled={!currentVideo} aria-label="Next song"><SkipForward size={22} fill="currentColor" /></button>
                    )}
                </div>
                <div className="np-volume">
                    <button className="icon-btn" onClick={onToggleMute} aria-label={silent ? 'Unmute' : 'Mute'}>
                        {silent ? <VolumeX size={20} /> : <Volume2 size={20} />}
                    </button>
                    <input
                        type="range" className="slider" min={0} max={1} step={0.02}
                        value={silent ? 0 : volume} aria-label="Volume on this device"
                        style={{ '--fill': `${(silent ? 0 : volume) * 100}%` }}
                        onChange={e => onVolume(Number(e.target.value))}
                    />
                </div>
            </div>
            <SeekBar sync={sync} />
        </section>
    )
}
