import React, { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, Image as ImageIcon, Link2, ListMusic, Lock, MessageCircle, Play, Plus, Users, Video } from 'lucide-react'
import { supabase } from '../lib/supabaseClient'
import { useAuth } from '../context/AuthContext'
import { discordRPC } from '../services/discordRPC'
import { useRoomSync } from '../hooks/useRoomSync'
import { useTrackRoomPresence } from '../hooks/useGlobalPresence'
import { displayNameOf } from '../sync/host'
import Player from '../components/Player'
import Toasts, { useToasts } from '../components/Toasts'
import DiscordRPCModal, { DiscordIcon } from '../components/DiscordRPCModal'
import SyncBadge from '../components/room/SyncBadge'
import NowPlaying from '../components/room/NowPlaying'
import QueuePanel from '../components/room/QueuePanel'
import ChatPanel from '../components/room/ChatPanel'
import PeoplePanel, { Avatar } from '../components/room/PeoplePanel'
import AddSongs from '../components/room/AddSongs'

const MAX_MESSAGES = 300
const readSetting = (key, fallback) => localStorage.getItem(key) ?? fallback

/** Loads the room and checks access, then hands over to the live room. */
export default function RoomPage() {
    const { id } = useParams()
    return <RoomGate key={id} id={id} />
}

function RoomGate({ id }) {
    const { user } = useAuth()
    const [room, setRoom] = useState(null)
    const [problem, setProblem] = useState(null) // 'missing' | 'network'
    const [unlocked, setUnlocked] = useState(false)
    const [password, setPassword] = useState('')
    const [wrong, setWrong] = useState(false)
    const [attempt, setAttempt] = useState(0)

    useEffect(() => {
        let cancelled = false
        setProblem(null)
        supabase.from('rooms').select('*').eq('id', id).maybeSingle().then(({ data, error }) => {
            if (cancelled) return
            if (data) setRoom(data)
            // 22P02: the link isn't a valid room id at all
            else setProblem(error && error.code !== '22P02' ? 'network' : 'missing')
        })
        return () => { cancelled = true }
    }, [id, attempt])

    if (problem) {
        return (
            <main className="center-page">
                <h1>{problem === 'missing' ? 'This room doesn’t exist' : 'Couldn’t load this room'}</h1>
                <p>{problem === 'missing' ? 'It may have been deleted, or the link is incomplete.' : 'Check your connection, then try again.'}</p>
                <div className="row">
                    {problem === 'network' && <button className="btn btn-primary" onClick={() => setAttempt(a => a + 1)}>Try again</button>}
                    <Link className="btn btn-outline" to="/dashboard">See all rooms</Link>
                </div>
            </main>
        )
    }
    if (!room) return <main className="center-page" aria-busy="true"><p>Opening the room…</p></main>

    if (room.is_private && room.host_id !== user.id && !unlocked) {
        const submit = (e) => {
            e.preventDefault()
            if (password === room.password_hash) setUnlocked(true)
            else setWrong(true)
        }
        return (
            <main className="center-page">
                <form className="gate" onSubmit={submit}>
                    <Lock size={28} />
                    <h1>{room.name}</h1>
                    <p>This room is private. Ask the host for the password.</p>
                    <input className="input" type="password" autoFocus value={password} aria-label="Room password" placeholder="Room password"
                        aria-invalid={wrong} onChange={e => { setPassword(e.target.value); setWrong(false) }} />
                    {wrong && <p className="error-text" role="alert">That password doesn’t match. Try again.</p>}
                    <button className="btn btn-primary">Enter room</button>
                    <Link className="btn btn-quiet" to="/dashboard">See all rooms</Link>
                </form>
            </main>
        )
    }
    return <LiveRoom room={room} user={user} />
}

function LiveRoom({ room, user }) {
    const playerRef = useRef(null)
    const messageId = useRef(0)
    const { toasts, notify } = useToasts()

    const [tab, setTab] = useState('queue')
    const tabRef = useRef(tab); tabRef.current = tab
    const [messages, setMessages] = useState([])
    const [unread, setUnread] = useState(0)
    const [requests, setRequests] = useState([])
    const [adding, setAdding] = useState(false)
    const [showDiscord, setShowDiscord] = useState(false)
    const [artMode, setArtMode] = useState(() => readSetting('syncytm_music_mode', 'false') === 'true')
    const [volume, setVolume] = useState(() => {
        const saved = Number(readSetting('syncytm_volume', '1'))
        return saved >= 0 && saved <= 1 ? saved : 1
    })
    const [muted, setMuted] = useState(false)

    const addMessage = (message) =>
        setMessages(prev => [...prev, { ...message, id: messageId.current++ }].slice(-MAX_MESSAGES))

    const sync = useRoomSync({
        room, user, enabled: true, playerRef, notify,
        onChat: (sender, text) => {
            addMessage({ senderId: sender.id, name: sender.name.split('@')[0], text, mine: sender.id === user.id })
            if (tabRef.current !== 'chat') setUnread(n => n + 1)
        },
        onSongRequest: (sender, video) => {
            const name = sender.name.split('@')[0]
            setRequests(prev => [...prev, { id: messageId.current++, name, video }].slice(-50))
            notify(`${name} asked for “${video.title}”`)
        }
    })
    useTrackRoomPresence(room.id, user.id)

    const { currentVideo, isPlaying, url, peers, canControl, isAuthority } = sync

    // Announce changes of host, but not the initial state.
    const wasAway = useRef(null)
    useEffect(() => {
        const standIn = sync.isActingHost ? 'You’re' : `${sync.actingHost?.username || 'Someone'} is`
        if (sync.ownerAway && wasAway.current === false) notify(`The host left. ${standIn} standing in.`)
        if (!sync.ownerAway && wasAway.current && !sync.isRoomOwner) notify('The host is back')
        wasAway.current = sync.ownerAway
    }, [sync.ownerAway]) // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        const previous = document.title
        document.title = currentVideo && isPlaying ? `${currentVideo.title} | ${room.name}` : `${room.name} | SyncYTM`
        return () => { document.title = previous }
    }, [currentVideo, isPlaying, room.name])

    // Discord: only sent when something changes, since it counts the time by itself.
    const [discord, setDiscord] = useState(() => discordRPC.getState())
    useEffect(() => discordRPC.subscribe(setDiscord), [])
    const discordOn = discord.enabled && discord.status === 'connected'
    useEffect(() => {
        if (!discordOn) return
        const base = window.location.protocol === 'https:' ? window.location.origin : 'https://syncytm.netlify.app'
        discordRPC.updateActivity({
            title: currentVideo?.title || '', artist: currentVideo?.channel || '',
            thumbnail: currentVideo?.thumbnail || '', videoId: currentVideo?.id || '',
            progress: sync.getTime(), duration: sync.duration, isPlaying,
            roomName: room.name, roomUrl: `${base}/room/${room.id}`
        })
    }, [currentVideo, isPlaying, sync.duration, sync.epoch, discordOn]) // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => () => discordRPC.clearActivity(), [])

    const openTab = (name) => {
        setTab(name)
        if (name === 'chat') setUnread(0)
    }
    const toggleArt = () => {
        localStorage.setItem('syncytm_music_mode', String(!artMode))
        setArtMode(!artMode)
    }
    const changeVolume = (value) => {
        setVolume(value)
        setMuted(false)
        localStorage.setItem('syncytm_volume', String(value))
    }
    const invite = async () => {
        const link = `${window.location.origin}/room/${room.id}`
        try {
            await navigator.clipboard.writeText(link)
            notify(room.is_private ? 'Link copied. They’ll also need the password.' : 'Link copied. Send it to your friends.', 'success')
        } catch {
            window.prompt('Copy this link:', link)
        }
    }
    const sendChat = (text) => {
        if (!sync.sendChat(text)) {
            notify('You’re offline, so that wasn’t sent', 'warning')
            return false
        }
        addMessage({ senderId: user.id, name: displayNameOf(user), text, mine: true })
        return true
    }
    const requestSong = (video) => {
        const sent = sync.requestSong(video)
        notify(sent ? 'Request sent to the host' : 'You’re offline, so that wasn’t sent', sent ? 'success' : 'warning')
        return sent
    }
    const closeRequest = (r) => setRequests(prev => prev.filter(x => x.id !== r.id))

    const tabs = [
        { id: 'queue', label: 'Queue', Icon: ListMusic, count: sync.queue.length },
        { id: 'chat', label: 'Chat', Icon: MessageCircle, count: unread, alert: true },
        { id: 'people', label: 'People', Icon: Users, count: isAuthority && requests.length ? requests.length : peers.length + 1, alert: isAuthority && requests.length > 0 }
    ]

    return (
        <div className="room">
            {currentVideo && <div className="room-glow" style={{ backgroundImage: `url("${currentVideo.thumbnail}")` }} aria-hidden="true" />}
            <Toasts toasts={toasts} />

            <header className="room-head">
                <Link className="icon-btn" to="/dashboard" aria-label="Leave room" title="Leave room"><ArrowLeft size={20} /></Link>
                <h1 title={room.name}>{room.name}</h1>
                <SyncBadge store={sync.statusStore} connection={sync.connection} isResyncing={sync.isResyncing} onResync={sync.resync} />
                <span className="spacer" />
                <button className="avatars" onClick={() => openTab('people')} aria-label={`${peers.length + 1} people here`}>
                    {[{ peerId: user.id, username: displayNameOf(user) }, ...peers].slice(0, 4).map(p => <Avatar key={p.peerId} id={p.peerId} name={p.username} />)}
                    {peers.length > 3 && <span className="avatar is-more">+{peers.length - 3}</span>}
                </button>
                <button className={`icon-btn ${discordOn ? 'is-discord' : ''}`} onClick={() => setShowDiscord(true)} aria-label="Discord status" title={discordOn ? 'Showing on Discord' : 'Show on Discord'}>
                    <DiscordIcon size={20} color="currentColor" />
                </button>
                <button className="icon-btn" onClick={toggleArt} aria-pressed={artMode} aria-label={artMode ? 'Show video' : 'Show artwork only'} title={artMode ? 'Show video' : 'Show artwork only'}>
                    {artMode ? <Video size={20} /> : <ImageIcon size={20} />}
                </button>
                <button className="btn btn-outline invite" onClick={invite}><Link2 size={18} /> <span>Copy invite</span></button>
            </header>

            <main className="room-main">
                <div className="stage-col">
                    <div className={`stage ${url ? 'has-video' : ''} ${artMode && currentVideo ? 'is-art' : ''}`}>
                        {url ? (
                            <div className="stage-video">
                                <Player url={url} playing={isPlaying && !sync.locallyPaused} volume={volume} muted={muted} playerRef={playerRef} events={sync.playerEvents} />
                            </div>
                        ) : (
                            <div className="empty">
                                <h2>Nothing playing yet</h2>
                                <p>{!canControl ? 'Music starts here as soon as someone plays a song.'
                                    : sync.queue.length ? 'Your queue is ready. It starts for everyone here.' : 'Add the first song and it starts for everyone.'}</p>
                                {canControl && sync.queue.length > 0
                                    ? <button className="btn btn-primary" onClick={sync.play}><Play size={18} fill="currentColor" /> Play the queue</button>
                                    : <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus size={18} /> {canControl ? 'Add songs' : 'Request a song'}</button>}
                            </div>
                        )}
                        {artMode && currentVideo && (
                            <div className="stage-art"><img src={`https://i.ytimg.com/vi/${currentVideo.id}/hqdefault.jpg`} alt="" /></div>
                        )}
                        {sync.needsGesture && !sync.locallyPaused && (
                            <button className="stage-cover" onClick={sync.rejoin}>
                                <span className="play-btn"><Play size={26} fill="currentColor" style={{ marginLeft: 3 }} /></span>
                                <strong>Join the music</strong>
                                <span>Your browser needs a click before it plays sound.</span>
                            </button>
                        )}
                        {sync.locallyPaused && isPlaying && (
                            <button className="stage-cover" onClick={sync.rejoin}>
                                <span className="play-btn"><Play size={26} fill="currentColor" style={{ marginLeft: 3 }} /></span>
                                <strong>Rejoin the room</strong>
                                <span>You paused. Everyone else is still listening.</span>
                            </button>
                        )}
                    </div>
                    <NowPlaying sync={sync} volume={volume} muted={muted} onVolume={changeVolume} onToggleMute={() => (volume === 0 ? changeVolume(0.5) : setMuted(!muted))} />
                </div>

                <aside className="side">
                    <div className="tabs" role="tablist" aria-label="Room">
                        {tabs.map(({ id, label, Icon, count, alert }) => (
                            <button key={id} role="tab" id={`tab-${id}`} aria-selected={tab === id} aria-controls="room-panel" onClick={() => openTab(id)}>
                                <Icon size={18} /> {label} {count > 0 && <span className={`count ${alert ? 'is-alert' : ''}`}>{count}</span>}
                            </button>
                        ))}
                    </div>
                    <div className="panel" role="tabpanel" id="room-panel" aria-labelledby={`tab-${tab}`}>
                        {tab === 'queue' && <QueuePanel sync={sync} onAdd={() => setAdding(true)} />}
                        {tab === 'chat' && <ChatPanel messages={messages} onSend={sendChat} />}
                        {tab === 'people' && (
                            <PeoplePanel
                                sync={{ ...sync, ownerId: room.host_id }} user={user} requests={requests}
                                onApprove={r => { sync.addToQueue([r.video]); closeRequest(r) }} onDeny={closeRequest}
                            />
                        )}
                    </div>
                    {tab === 'queue' && sync.queue.length > 0 && (
                        <div className="side-foot">
                            <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus size={18} /> {canControl ? 'Add songs' : 'Request a song'}</button>
                        </div>
                    )}
                </aside>
            </main>

            {adding && <AddSongs canControl={canControl} onAdd={sync.addToQueue} onRequest={requestSong} onClose={() => setAdding(false)} />}
            <DiscordRPCModal isOpen={showDiscord} onClose={() => setShowDiscord(false)} />
        </div>
    )
}
