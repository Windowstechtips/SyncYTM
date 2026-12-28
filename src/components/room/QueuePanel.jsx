import React, { useEffect, useRef, useState } from 'react'
import { CheckSquare, Infinity as InfinityIcon, Plus, Trash2 } from 'lucide-react'

export default function QueuePanel({ sync, onAdd }) {
    const { queue, currentIndex, canControl, infiniteQueue, isFetchingNext, isPlaying } = sync
    const [selecting, setSelecting] = useState(false)
    const [selected, setSelected] = useState(new Set())
    const [confirmClear, setConfirmClear] = useState(false)
    const currentRef = useRef(null)

    useEffect(() => { currentRef.current?.scrollIntoView({ block: 'nearest' }) }, [currentIndex])
    useEffect(() => {
        if (!confirmClear) return
        const timer = setTimeout(() => setConfirmClear(false), 4000)
        return () => clearTimeout(timer)
    }, [confirmClear])

    // Songs can disappear while you're choosing, because other people can remove them.
    const chosen = queue.filter(v => selected.has(v.queueItemId))
    const stopSelecting = () => { setSelecting(false); setSelected(new Set()) }
    const toggle = (id) => setSelected(prev => {
        const next = new Set(prev)
        next.has(id) ? next.delete(id) : next.add(id)
        return next
    })

    return (
        <>
            {(canControl || infiniteQueue) && <div className="panel-bar">
                {selecting && canControl ? (
                    <>
                        <button className="btn btn-quiet btn-sm" onClick={() => setSelected(chosen.length === queue.length ? new Set() : new Set(queue.map(v => v.queueItemId)))}>
                            {chosen.length === queue.length ? 'Select none' : 'Select all'}
                        </button>
                        <span className="spacer" />
                        <button className="btn btn-danger btn-sm" disabled={!chosen.length} onClick={() => { sync.removeItems(chosen.map(v => v.queueItemId)); stopSelecting() }}>
                            Remove {chosen.length || ''}
                        </button>
                        <button className="btn btn-quiet btn-sm" onClick={stopSelecting}>Done</button>
                    </>
                ) : (
                    <>
                        <button
                            className={`chip ${infiniteQueue ? 'is-on' : ''}`}
                            onClick={sync.toggleInfinite} disabled={!canControl} aria-pressed={infiniteQueue}
                            title="When the queue runs out, keep adding songs similar to the ones in it"
                        >
                            <InfinityIcon size={16} /> {isFetchingNext ? 'Finding a song' : 'Keep playing'}
                        </button>
                        <span className="spacer" />
                        {canControl && queue.length > 0 && (
                            <>
                                <button className="icon-btn" onClick={() => setSelecting(true)} aria-label="Select songs" title="Select songs"><CheckSquare size={18} /></button>
                                {confirmClear
                                    ? <button className="btn btn-danger btn-sm" autoFocus onClick={() => { sync.clearQueue(); setConfirmClear(false) }}>Clear all {queue.length}?</button>
                                    : <button className="icon-btn" onClick={() => setConfirmClear(true)} aria-label="Clear queue" title="Clear queue"><Trash2 size={18} /></button>}
                            </>
                        )}
                    </>
                )}
            </div>}

            {queue.length === 0 ? (
                <div className="empty">
                    <h3>The queue is empty</h3>
                    <p>{canControl ? 'Search for a song, or paste a YouTube link or playlist.' : 'Ask for a song and the host can add it.'}</p>
                    <button className="btn btn-primary" onClick={onAdd}><Plus size={18} /> {canControl ? 'Add songs' : 'Request a song'}</button>
                </div>
            ) : (
                <ol className="queue">
                    {queue.map((video, i) => {
                        const isCurrent = i === currentIndex
                        const isChosen = selecting && selected.has(video.queueItemId)
                        const act = () => (selecting ? toggle(video.queueItemId) : sync.playVideo(video))
                        return (
                            <li
                                key={video.queueItemId} ref={isCurrent ? currentRef : null}
                                className={`track ${isCurrent ? 'is-current' : ''} ${isChosen ? 'is-chosen' : ''} ${i < currentIndex ? 'is-played' : ''}`}
                            >
                                <button className="track-main" onClick={act} disabled={!canControl} aria-current={isCurrent || undefined} aria-pressed={selecting ? isChosen : undefined}>
                                    <span className="track-art">
                                        <img src={video.thumbnail} alt="" loading="lazy" />
                                        {isCurrent && !selecting && <span className={`bars ${isPlaying ? '' : 'is-still'}`}><i /><i /><i /></span>}
                                        {selecting && <span className="tick">{isChosen ? '✓' : ''}</span>}
                                    </span>
                                    <span className="track-text">
                                        <strong title={video.title}>{video.title}</strong>
                                        <small>{video.channel}{video.addedByInfinite && <InfinityIcon size={13} aria-label="Added automatically" />}</small>
                                    </span>
                                </button>
                                {canControl && !selecting && (
                                    <button className="icon-btn track-remove" onClick={() => sync.removeItems([video.queueItemId])} aria-label={`Remove ${video.title}`}><Trash2 size={16} /></button>
                                )}
                            </li>
                        )
                    })}
                </ol>
            )}
        </>
    )
}
