import React, { useRef, useState } from 'react'
import { Check, Loader2, Plus, Search } from 'lucide-react'
import Modal from '../Modal'
import { extractPlaylistId, extractVideoId, getPlaylistItems, searchYoutube } from '../../services/youtube'

const looksLikePlaylist = (text) =>
    /[?&]list=/.test(text) && !extractVideoId(text) && Boolean(extractPlaylistId(text))

/** One box for everything: song names, video links and playlist links. */
export default function AddSongs({ canControl, onAdd, onRequest, onClose }) {
    const [query, setQuery] = useState('')
    const [state, setState] = useState({ status: 'idle' })
    const [selected, setSelected] = useState(new Set())
    const [added, setAdded] = useState(new Set())
    const latest = useRef(0)

    const run = async (e) => {
        e.preventDefault()
        const text = query.trim()
        if (!text) return
        const ticket = ++latest.current // ignore answers to older searches
        setState({ status: 'loading' })
        setAdded(new Set())
        try {
            if (looksLikePlaylist(text)) {
                if (!canControl) throw new Error('Only people with control can add playlists. Request songs one at a time.')
                const { title, videos } = await getPlaylistItems(text)
                if (ticket !== latest.current) return
                if (!videos.length) throw new Error('That playlist has no playable videos.')
                setSelected(new Set(videos.map((_, i) => i)))
                setState({ status: 'playlist', title, videos })
            } else {
                const videos = await searchYoutube(text)
                if (ticket !== latest.current) return
                setState({ status: 'results', videos })
            }
        } catch (err) {
            if (ticket === latest.current) setState({ status: 'error', message: err.message || 'Something went wrong. Try again.' })
        }
    }

    const choose = (video) => {
        if (canControl) onAdd([video])
        else if (!onRequest(video)) return
        setAdded(prev => new Set(prev).add(video.id))
    }

    const toggle = (i) => setSelected(prev => {
        const next = new Set(prev)
        next.has(i) ? next.delete(i) : next.add(i)
        return next
    })

    const { status, videos = [] } = state
    return (
        <Modal title={canControl ? 'Add songs' : 'Request a song'} onClose={onClose} wide>
            <form className="search-form" onSubmit={run}>
                <input
                    className="input" autoFocus value={query} onChange={e => setQuery(e.target.value)}
                    placeholder={canControl ? 'Song, artist, video link or playlist link' : 'Song, artist or video link'}
                    aria-label="Search YouTube"
                />
                <button className="btn btn-primary" disabled={!query.trim() || status === 'loading'}>
                    {status === 'loading' ? <Loader2 size={18} className="spin" /> : <Search size={18} />} Search
                </button>
            </form>

            {status === 'idle' && canControl && <p className="hint">Playlists need to be public or unlisted.</p>}
            {status === 'error' && <p className="error-text" role="alert">{state.message}</p>}
            {status === 'results' && videos.length === 0 && <p className="hint">Nothing found. Try fewer words, or paste a link.</p>}

            {status === 'playlist' && (
                <div className="playlist-bar">
                    <div className="track-text"><strong>{state.title}</strong><small>{selected.size} of {videos.length} selected</small></div>
                    <button className="btn btn-quiet btn-sm" onClick={() => setSelected(selected.size === videos.length ? new Set() : new Set(videos.map((_, i) => i)))}>
                        {selected.size === videos.length ? 'Select none' : 'Select all'}
                    </button>
                    <button className="btn btn-primary btn-sm" disabled={!selected.size} onClick={() => { onAdd(videos.filter((_, i) => selected.has(i))); onClose() }}>
                        Add {selected.size} {selected.size === 1 ? 'song' : 'songs'}
                    </button>
                </div>
            )}

            {(status === 'results' || status === 'playlist') && (
                <ul className="results">
                    {videos.map((video, i) => {
                        const inList = status === 'playlist'
                        const done = inList ? selected.has(i) : added.has(video.id)
                        return (
                            <li key={`${video.id}-${i}`}>
                                <button className={`track-main ${done ? 'is-chosen' : ''}`} onClick={() => (inList ? toggle(i) : choose(video))} aria-pressed={done}>
                                    <span className="track-art is-wide"><img src={video.thumbnail} alt="" loading="lazy" /></span>
                                    <span className="track-text"><strong title={video.title}>{video.title}</strong><small>{video.channel}</small></span>
                                    <span className="result-state">{done ? <Check size={18} /> : <Plus size={18} />}</span>
                                </button>
                            </li>
                        )
                    })}
                </ul>
            )}
        </Modal>
    )
}
