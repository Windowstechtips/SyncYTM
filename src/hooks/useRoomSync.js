import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabaseClient'
import { getNextInfiniteQueueTrack } from '../services/youtube'
import { ClockSync } from '../sync/clock'
import { DriftController, anchorTime, isUserSeek, positionAt } from '../sync/timeline'
import { appendToQueue, chunk, ensureQueueItemId, findCurrentIndex, normalizeQueue, removeFromQueue } from '../sync/queue'
import { electActingHost, identityOf } from '../sync/host'
import { createStore } from '../sync/store'
import { useRoomChannel } from './useRoomChannel'

/*
 * How the room stays in sync
 * --------------------------
 * One client is the authority: the owner, or an elected stand-in while they're away.
 * Everyone keeps an anchor ("the room was at `pos` at time `at`") and works out where
 * the room should be right now from that. The authority re-publishes the anchor every
 * few seconds, listeners measure their drift against it and seek only when they must.
 *
 * Player events are never trusted directly. A pause might be a person, a buffer, or the
 * browser blocking autoplay, so events are compared with the state the room should be in.
 *
 * Wire format: shared with the desktop app (SyncYTM-Rust). Only ever ADD optional fields.
 */

const TICK_MS = 500
const PING_MS = 4000
const HOST_AWAY_GRACE_MS = 3000
const HANDOFF_WINDOW_MS = 15000
const PROVISIONAL_MS = 8000
const PING_STALE_MS = 13000
const SAVE_PROGRESS_MS = 20000
const UNCONFIRMED_MS = 30000 // how long to remember songs the host has not shown it received
const QUEUE_CHUNK = 250   // Realtime drops messages over 256 KB
const MAX_PLAYBACK_ERRORS = 5

const YT = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 }

const CONTROL_TYPES = new Set([
    'play', 'pause', 'seek', 'play-video', 'queue-add', 'queue-add-batch',
    'queue-remove', 'queue-remove-batch', 'queue-clear', 'infinite-queue-toggle'
])
const AUTHORITY_TYPES = new Set(['sync-state', 'time-ping', 'time-update', 'grant-remote', 'sync-remotes'])

const watchUrl = (video) => (video?.id ? `https://www.youtube.com/watch?v=${video.id}` : '')
const onPhone = () => window.matchMedia?.('(pointer: coarse)').matches

export const useRoomSync = ({ room, user, enabled, playerRef, notify, onChat, onSongRequest }) => {
    const roomId = room?.id
    const ownerId = room?.host_id

    // ---- Shared state. The ref is the truth; React state mirrors it for rendering. ----
    const [view, setView] = useState({
        queue: [], currentVideo: null, isPlaying: false, infiniteQueue: false, remotes: new Set()
    })
    const S = useRef(view)
    const lastIndex = useRef(-1)
    const commit = useCallback((patch) => {
        S.current = { ...S.current, ...patch }
        const idx = findCurrentIndex(S.current.queue, S.current.currentVideo)
        if (idx !== -1) lastIndex.current = idx
        setView(S.current)
    }, [])

    const [locallyPaused, setLocallyPausedState] = useState(false)
    const [needsGesture, setNeedsGesture] = useState(false)
    const [isResyncing, setIsResyncing] = useState(false)
    const [isFetchingNext, setIsFetchingNext] = useState(false)
    const [duration, setDuration] = useState(0)
    const [epoch, setEpoch] = useState(0) // bumps whenever the room jumps to a new position

    const statusStore = useRef(null)
    if (!statusStore.current) statusStore.current = createStore({ health: 'idle', drift: null, rtt: null })

    // ---- Engine internals ----
    const anchor = useRef({ pos: 0, at: Date.now(), provisional: false })
    const clock = useRef(new ClockSync())
    const drift = useRef(new DriftController())
    const lastSample = useRef(null)          // last known { time, at } of our player
    const graceUntil = useRef(0)             // until then, player events are our own echoes
    const hasStarted = useRef(false)         // has this track actually played yet?
    const stuckSince = useRef(0)
    const stalledAt = useRef(0)
    const lastSelfAlign = useRef(0)
    const reconcileTimer = useRef(null)
    const localPause = useRef(false)
    const lastCommandAt = useRef(0)
    const lastPingAt = useRef(0)
    const queueMismatch = useRef(0)
    const pendingRequests = useRef(new Set())
    const lastRequestAt = useRef(0)
    const manualTimer = useRef(null)
    const servedRequests = useRef(new Map())
    const hostAnswersPings = useRef(false)
    const handoffWindowUntil = useRef(0)
    const holdPingsUntil = useRef(0)
    const wasAuthorityUntil = useRef(0)
    const playbackErrors = useRef(0)
    const fetchingNext = useRef(false)
    const playWhenFetched = useRef(false)
    const recommended = useRef(new Set())
    const initialised = useRef(false)

    const unconfirmed = useRef(new Map()) // queueItemId -> { video, until }: added here, not yet seen at the host
    const role = useRef({ isAuthority: false, isOwner: false, authorityId: null, canControl: false })
    const notifyRef = useRef(notify); notifyRef.current = notify
    const onChatRef = useRef(onChat); onChatRef.current = onChat
    const onSongRequestRef = useRef(onSongRequest); onSongRequestRef.current = onSongRequest

    const setLocalPause = (value) => {
        localPause.current = value
        setLocallyPausedState(value)
    }

    // ---- Player access ----
    const player = () => {
        const p = playerRef.current?.getInternalPlayer?.()
        if (typeof p?.getPlayerState !== 'function' || typeof p.getCurrentTime !== 'function') return null
        // While a new track loads, the player still reports the old one's position.
        const loaded = p.getVideoData?.()?.video_id
        if (loaded && S.current.currentVideo && loaded !== S.current.currentVideo.id) return null
        return p
    }

    const expectEcho = (ms = 1200) => {
        graceUntil.current = Math.max(graceUntil.current, Date.now() + ms)
        lastSample.current = null
    }

    const target = () => positionAt(anchor.current, S.current.isPlaying, Date.now())

    const setAnchor = (pos, at = Date.now(), provisional = false) => {
        anchor.current = { pos: Math.max(0, Number(pos) || 0), at, provisional }
    }

    const seekPlayer = (time) => {
        const p = player()
        if (!p) return false
        const total = p.getDuration?.() || 0
        expectEcho()
        p.seekTo(Math.max(0, total > 1 ? Math.min(time, total - 0.5) : time), true)
        if (!S.current.isPlaying) p.pauseVideo()
        return true
    }

    /** Move our player to where the room is, allowing for how long a seek takes here. */
    const alignToRoom = (minDrift = 0.3) => {
        const p = player()
        if (!p) return
        const off = target() - p.getCurrentTime()
        if (Math.abs(off) <= minDrift) return
        // Seeking a paused player costs nothing, so it mustn't use or teach us the seek delay.
        const moving = S.current.isPlaying && p.getPlayerState() === YT.PLAYING
        const lead = moving ? drift.current.noteCorrection(Date.now()) : 0
        seekPlayer(target() + lead)
    }

    /** The position to publish. A stalled host reports where the room is, not where it got stuck. */
    const authorityPosition = () => {
        const p = player()
        return p && p.getPlayerState() === YT.PLAYING && hasStarted.current ? p.getCurrentTime() : target()
    }

    // ---- Persistence (row level security only lets the owner write) ----
    const saveTimer = useRef(null)
    const pendingSave = useRef(null)
    const flushSave = useCallback(async () => {
        clearTimeout(saveTimer.current)
        const patch = pendingSave.current
        pendingSave.current = null
        if (!patch || !roomId) return
        const { error } = await supabase.from('rooms').update(patch).eq('id', roomId)
        if (error) console.warn('[Room] Could not save room state:', error.message)
    }, [roomId])

    const save = useCallback((patch) => {
        if (!role.current.isOwner) return
        pendingSave.current = { ...pendingSave.current, ...patch }
        clearTimeout(saveTimer.current)
        saveTimer.current = setTimeout(flushSave, 400)
    }, [flushSave])

    const savePlayback = () => save({
        current_video: S.current.currentVideo,
        is_playing: S.current.isPlaying,
        progress: authorityPosition(),
        last_updated_at: new Date().toISOString()
    })

    useEffect(() => {
        window.addEventListener('pagehide', flushSave)
        return () => {
            window.removeEventListener('pagehide', flushSave)
            flushSave()
        }
    }, [flushSave])

    // ---- Applying changes (shared by local actions and incoming messages) ----
    const resetTrackState = () => {
        hasStarted.current = false
        stuckSince.current = 0
        stalledAt.current = 0
        drift.current.reset()
        expectEcho(1500)
    }

    const applyTrack = (video, { pos = 0, at = Date.now(), playing = true, provisional = false } = {}) => {
        // Videos from older clients may lack a row id: use the matching queue row if there is one.
        const item = video.queueItemId ? video : S.current.queue.find(v => v.id === video.id) || ensureQueueItemId(video)
        const sameVideo = S.current.currentVideo?.id === item.id
        setAnchor(pos, at, provisional)
        resetTrackState()
        commit({ currentVideo: item, isPlaying: playing })
        setEpoch(e => e + 1)
        if (!sameVideo) {
            setDuration(0)
        } else {
            // Same video means the player won't reload, so restart it by hand.
            hasStarted.current = true
            seekPlayer(target())
            if (playing && !localPause.current) player()?.playVideo()
        }
    }

    const applyPlay = (pos, at) => {
        setAnchor(pos, at)
        drift.current.reset()
        expectEcho()
        commit({ isPlaying: true })
        setEpoch(e => e + 1)
        alignToRoom()
        if (!localPause.current) player()?.playVideo()
    }

    const applyPause = (pos) => {
        if (typeof pos === 'number') setAnchor(pos)
        else setAnchor(player()?.getCurrentTime() ?? target())
        drift.current.reset()
        expectEcho()
        commit({ isPlaying: false })
        setEpoch(e => e + 1)
        player()?.pauseVideo()
        alignToRoom(0.15)
    }

    const applySeek = (pos, at) => {
        setAnchor(pos, at)
        drift.current.reset()
        setEpoch(e => e + 1)
        seekPlayer(target())
    }

    const applyFullState = (state, at) => {
        const patch = {}
        if (Array.isArray(state.queue)) patch.queue = normalizeQueue(state.queue)
        if (typeof state.infiniteQueue === 'boolean') patch.infiniteQueue = state.infiniteQueue
        if (Object.keys(patch).length) commit(patch)

        const video = state.currentVideo
        const playing = Boolean(state.isPlaying)
        const pos = Number(state.time) || 0
        if (!video?.id) return

        const current = S.current.currentVideo
        const sameTrack = current?.id === video.id
            && (!video.queueItemId || !current.queueItemId || video.queueItemId === current.queueItemId)

        if (!sameTrack) {
            applyTrack(video, { pos, at, playing })
        } else if (playing !== S.current.isPlaying) {
            playing ? applyPlay(pos, at) : applyPause(pos)
        } else {
            setAnchor(pos, at)
            alignToRoom()
        }
    }

    // ---- Sending ----
    const sendRef = useRef(() => false)
    const send = (data, to) => sendRef.current(data, to)

    /** Our best estimate of the authority's clock, attached to commands so delays cancel out. */
    const hostNow = () => (role.current.isAuthority ? Date.now() : clock.current.toHost(Date.now()))

    const sendFullState = (to, extra = {}) => {
        const { queue, currentVideo, isPlaying, infiniteQueue } = S.current
        const [first = [], ...rest] = chunk(queue, QUEUE_CHUNK)
        send({
            type: 'sync-state',
            _fromHost: true,
            ...extra,
            hostSentAt: Date.now(),
            state: { url: watchUrl(currentVideo), currentVideo, isPlaying, infiniteQueue, queue: first, time: authorityPosition() }
        }, to)
        rest.forEach(videos => send({ type: 'queue-add-batch', videos }, to))
        send({ type: 'sync-remotes', remotes: [...S.current.remotes], _fromHost: true }, to)
    }

    const sendPing = () => {
        if (!role.current.isAuthority || !S.current.currentVideo) return
        if (Date.now() < holdPingsUntil.current) return
        if (S.current.isPlaying && anchor.current.provisional) return
        send({
            type: 'time-ping',
            time: authorityPosition(),
            hostSentAt: Date.now(),
            playing: S.current.isPlaying,
            videoId: S.current.currentVideo.id,
            queueLength: S.current.queue.length
        })
    }

    const requestSync = (force = false) => {
        if (role.current.isAuthority) return
        const now = Date.now()
        if (!force && now - lastRequestAt.current < 2600) return
        if (!send({ type: 'request-sync', clientSentAt: now, requesterId: user?.id })) return
        lastRequestAt.current = now
        pendingRequests.current.add(now)
        // Forget unanswered requests so the set can't grow.
        pendingRequests.current.forEach(t => { if (now - t > 10000) pendingRequests.current.delete(t) })
    }

    const sampleClock = () => {
        if (role.current.isAuthority) return
        const now = Date.now()
        pendingRequests.current.add(now)
        send({ type: 'clock-ping', t0: now }, role.current.authorityId)
        // Desktop apps up to 1.4.2 don't answer clock pings, but their sync replies carry the same data.
        if (!hostAnswersPings.current) setTimeout(() => { if (!hostAnswersPings.current) requestSync() }, 1500)
    }

    const command = (data) => {
        lastCommandAt.current = Date.now()
        const at = hostNow()
        const sent = send(at === null ? data : { ...data, at })
        if (!sent) notifyRef.current('You’re offline. This change won’t reach the room yet.', 'warning')
        return sent
    }

    /** A song added just as the connection dropped never reached the host. Send it again. */
    const resendLostSongs = (hostQueue) => {
        if (!Array.isArray(hostQueue) || hostQueue.length >= QUEUE_CHUNK) return // longer queues arrive in parts
        const known = new Set(hostQueue.map(v => v?.queueItemId))
        const now = Date.now()
        const lost = []
        for (const [id, { video, until }] of unconfirmed.current) {
            if (known.has(id) || now > until || !role.current.canControl) unconfirmed.current.delete(id)
            else lost.push(video)
        }
        if (!lost.length) return
        commit({ queue: appendToQueue(S.current.queue, lost) })
        chunk(lost, QUEUE_CHUNK).forEach(videos => command({ type: 'queue-add-batch', videos }))
    }

    // ---- Receiving ----
    /** True if the host sent this before it could have heard about our latest command. */
    const predatesMyCommand = (hostSentAt) => {
        const sentLocal = clock.current.toLocal(hostSentAt)
        const margin = Math.min(1000, clock.current.rtt ?? 800)
        return (sentLocal ?? Date.now()) < lastCommandAt.current + margin
    }

    const onMessage = (data, sender) => {
        const now = Date.now()
        const { isAuthority, authorityId } = role.current
        const fromAuthority = sender.id === ownerId || sender.id === authorityId

        if (CONTROL_TYPES.has(data.type) && !fromAuthority && !S.current.remotes.has(sender.email)) {
            console.warn(`[Room] Ignored '${data.type}' from someone without control`)
            return
        }
        if (AUTHORITY_TYPES.has(data.type) && (isAuthority || !fromAuthority)) return

        const commandAt = () => anchorTime(isAuthority ? data.at : clock.current.toLocal(data.at), now)

        switch (data.type) {
            case 'chat':
                if (typeof data.payload === 'string') onChatRef.current(sender, data.payload)
                break

            case 'request-song':
                if (isAuthority && data.video?.id) onSongRequestRef.current(sender, data.video)
                break

            // -- Playback commands --
            case 'play':
                applyPlay(typeof data.time === 'number' ? data.time : target(), commandAt())
                if (isAuthority) savePlayback()
                break
            case 'pause':
                applyPause(data.time)
                if (isAuthority) savePlayback()
                break
            case 'seek':
                if (!Number.isFinite(data.time)) break
                applySeek(data.time, commandAt())
                if (isAuthority) savePlayback()
                break
            case 'play-video':
                if (!data.video?.id) break
                applyTrack(data.video, { at: commandAt(), provisional: true })
                if (isAuthority) savePlayback()
                break

            // -- Queue --
            case 'queue-add':
            case 'queue-add-batch': {
                const queue = appendToQueue(S.current.queue, data.videos || [data.video])
                if (queue === S.current.queue) break
                commit({ queue })
                save({ queue })
                break
            }
            case 'queue-remove':
            case 'queue-remove-batch': {
                const ids = data.itemIds || [data.itemId]
                ids.forEach(id => unconfirmed.current.delete(id))
                const queue = removeFromQueue(S.current.queue, ids)
                commit({ queue })
                save({ queue })
                break
            }
            case 'queue-clear':
                unconfirmed.current.clear()
                commit({ queue: [] })
                save({ queue: [] })
                break
            case 'infinite-queue-toggle':
                commit({ infiniteQueue: Boolean(data.enabled) })
                save({ infinite_queue: Boolean(data.enabled) })
                break

            // -- Clock --
            case 'clock-ping':
                if (isAuthority) send({ type: 'clock-pong', t0: data.t0, hostAt: Date.now() }, sender.id)
                break
            case 'clock-pong':
                if (sender.id !== authorityId || !pendingRequests.current.delete(data.t0)) break
                hostAnswersPings.current = true
                clock.current.addSample(data.t0, data.hostAt, now)
                break

            // -- Host → listeners --
            case 'request-sync': {
                if (!isAuthority) break
                if (now - (servedRequests.current.get(sender.id) || 0) < 1000) break
                servedRequests.current.set(sender.id, now)
                sendFullState(sender.id, { clientSentAt: data.clientSentAt, requesterId: sender.id })
                break
            }
            case 'sync-state': {
                if (!data.state) break
                // Desktop apps up to 1.4.2 answer the whole room, so check that this reply is to us.
                const mine = pendingRequests.current.delete(data.clientSentAt)
                if (mine) clock.current.addSample(data.clientSentAt, data.hostSentAt, now)
                if (predatesMyCommand(data.hostSentAt)) break
                const fallback = mine ? now - Math.min(5000, now - data.clientSentAt) / 2 : now
                applyFullState(data.state, anchorTime(clock.current.toLocal(data.hostSentAt) ?? fallback, now))
                resendLostSongs(data.state.queue)
                lastPingAt.current = now
                if (manualTimer.current) {
                    clearTimeout(manualTimer.current)
                    manualTimer.current = null
                    setIsResyncing(false)
                    notifyRef.current('Synced with the room', 'success')
                }
                break
            }
            case 'time-ping':
            case 'time-update': {
                if (!Number.isFinite(data.time) || predatesMyCommand(data.hostSentAt)) break
                lastPingAt.current = now
                const wrongTrack = data.videoId && data.videoId !== S.current.currentVideo?.id
                const wrongState = typeof data.playing === 'boolean' && data.playing !== S.current.isPlaying
                // A queue message may simply still be on its way, so wait for a second mismatch.
                const queueOff = Number.isFinite(data.queueLength) && data.queueLength !== S.current.queue.length
                queueMismatch.current = queueOff ? queueMismatch.current + 1 : 0
                if (data.queueLength === S.current.queue.length) unconfirmed.current.clear()
                if (wrongTrack || wrongState || queueMismatch.current >= 2) {
                    requestSync()
                    if (wrongTrack || wrongState) break
                }
                setAnchor(data.time, anchorTime(clock.current.toLocal(data.hostSentAt), now))
                break
            }
            case 'grant-remote': {
                const remotes = new Set(S.current.remotes)
                data.value ? remotes.add(data.targetEmail) : remotes.delete(data.targetEmail)
                commit({ remotes })
                if (data.targetEmail === identityOf(user)) {
                    notifyRef.current(data.value ? 'You can now control playback and the queue' : 'The host turned off your playback controls')
                }
                break
            }
            case 'sync-remotes':
                if (Array.isArray(data.remotes)) commit({ remotes: new Set(data.remotes) })
                break

            // -- Handing the room back to its owner --
            case 'request-host-handoff':
                if (sender.id === ownerId && (isAuthority || now < wasAuthorityUntil.current)) sendHandoff()
                break
            case 'host-handoff':
                if (!role.current.isOwner || now > handoffWindowUntil.current || !data.state) break
                handoffWindowUntil.current = 0
                holdPingsUntil.current = 0
                applyFullState(data.state, now - 100)
                save({ queue: S.current.queue, infinite_queue: S.current.infiniteQueue })
                savePlayback()
                sendPing()
                notifyRef.current('Picked up where the room is now')
                break
            default:
        }
    }

    const sendHandoff = () => {
        const { queue, currentVideo, isPlaying, infiniteQueue } = S.current
        if (!currentVideo && queue.length === 0) return
        const [first = [], ...rest] = chunk(queue, QUEUE_CHUNK)
        send({
            type: 'host-handoff',
            target: ownerId,
            state: { url: watchUrl(currentVideo), currentVideo, isPlaying, infiniteQueue, queue: first, time: authorityPosition() }
        }, ownerId)
        rest.forEach(videos => send({ type: 'queue-add-batch', videos }, ownerId))
    }

    const onConnected = (reason) => {
        if (role.current.isOwner) {
            if (reason === 'wake') return
            // Someone may have been hosting for us: ask for the live state before publishing ours.
            handoffWindowUntil.current = Date.now() + HANDOFF_WINDOW_MS
            holdPingsUntil.current = Date.now() + 1500
            send({ type: 'request-host-handoff' })
        } else {
            requestSync(true)
        }
    }

    const onPeerJoin = (peer) => {
        if (role.current.isAuthority && peer.peerId !== ownerId) sendFullState(peer.peerId)
    }

    const channel = useRoomChannel(enabled ? roomId : null, user, {
        onMessage,
        onPeerJoin,
        onConnected: () => onConnected('join'),
        onWake: () => onConnected('wake')
    })
    sendRef.current = channel.send
    const { peers, ready: presenceReady, otherTabLeads, status: connection } = channel

    // ---- Roles ----
    const isRoomOwner = Boolean(ownerId && user?.id === ownerId)
    const isOwner = isRoomOwner && !otherTabLeads
    const ownerPresent = isRoomOwner || peers.some(p => p.peerId === ownerId)

    // A host refreshing the page is gone for a second or two. Don't reshuffle the room for that.
    const [ownerAway, setOwnerAway] = useState(false)
    const sawOwner = useRef(false)
    useEffect(() => {
        if (!presenceReady || connection !== 'live') return
        if (ownerPresent) {
            sawOwner.current = true
            setOwnerAway(false)
            return
        }
        const timer = setTimeout(() => setOwnerAway(true), sawOwner.current ? HOST_AWAY_GRACE_MS : 0)
        return () => clearTimeout(timer)
    }, [presenceReady, ownerPresent, connection])

    const actingHost = useMemo(() => {
        if (!ownerAway || !user) return null
        const me = { peerId: user.id, userEmail: identityOf(user), username: user.user_metadata?.username || user.email }
        return electActingHost([me, ...peers], ownerId, view.remotes)
    }, [ownerAway, peers, ownerId, view.remotes, user])

    const isActingHost = Boolean(actingHost && actingHost.peerId === user?.id && !otherTabLeads)
    const isAuthority = isOwner || isActingHost
    const authorityId = ownerAway ? actingHost?.peerId || null : ownerId
    const canControl = isAuthority || isRoomOwner || view.remotes.has(identityOf(user))
    role.current = { isAuthority, isOwner, authorityId, canControl }

    // New authority means a new clock to measure against.
    const wasAuthority = useRef(false)
    useEffect(() => {
        if (wasAuthority.current && !isAuthority) {
            wasAuthorityUntil.current = Date.now() + HANDOFF_WINDOW_MS
            if (authorityId === ownerId) sendHandoff()
        }
        if (isAuthority && !wasAuthority.current) setAnchor(target(), Date.now(), anchor.current.provisional)
        wasAuthority.current = isAuthority

        clock.current.reset()
        pendingRequests.current.clear()
        hostAnswersPings.current = false
        drift.current.reset()
        if (isAuthority || connection !== 'live' || !authorityId) return

        lastPingAt.current = Date.now()
        const burst = [200, 700, 1300, 2500].map(ms => setTimeout(sampleClock, ms))
        const steady = setInterval(sampleClock, 20000)
        return () => {
            burst.forEach(clearTimeout)
            clearInterval(steady)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isAuthority, authorityId, connection])

    // ---- Load the saved room once ----
    useEffect(() => {
        if (!room || !enabled || initialised.current) return
        initialised.current = true
        const queue = normalizeQueue(room.queue)
        commit({ queue, infiniteQueue: Boolean(room.infinite_queue), remotes: new Set(room.remote_users || []) })

        const saved = room.current_video
        if (!saved?.id) return
        const elapsed = (Date.now() - new Date(room.last_updated_at).getTime()) / 1000
        // Position is saved regularly while the owner is here. If the last save is old, nobody
        // was playing: continue from there instead of skipping ahead by hours.
        const live = room.is_playing && elapsed > 0 && elapsed < (SAVE_PROGRESS_MS / 1000) * 1.5
        applyTrack(saved, { pos: (room.progress || 0) + (live ? elapsed : 0), playing: Boolean(room.is_playing) })
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [room, enabled])

    // ---- The heartbeat ----
    const tick = () => {
        const now = Date.now()
        const p = player()
        const { isPlaying, currentVideo } = S.current
        const authority = role.current.isAuthority
        const status = (health, off = null) =>
            statusStore.current.set({ health, drift: off, rtt: authority ? null : clock.current.rtt })

        if (!authority && channel.status === 'live' && now - lastPingAt.current > PING_STALE_MS) {
            requestSync()
            lastPingAt.current = now - PING_STALE_MS / 2 // try again shortly
        }
        if (!currentVideo) return status('idle')
        if (anchor.current.provisional && now - anchor.current.at > PROVISIONAL_MS) anchor.current.provisional = false

        const state = p?.getPlayerState()
        const time = p?.getCurrentTime() ?? 0

        // The authority keeps the room moving even if its own player can't get going.
        const total = p?.getDuration?.() || 0
        if (authority && isPlaying && total > 0 && state !== YT.PLAYING && target() > total + 2) {
            next()
            return
        }

        if (isPlaying && !localPause.current && state !== YT.PLAYING && state !== YT.BUFFERING && state !== YT.ENDED) {
            stuckSince.current = stuckSince.current || now
            const stuckFor = now - stuckSince.current
            if (p && stuckFor > 1500 && now > graceUntil.current) p.playVideo()
            if (p && stuckFor > 3500) setNeedsGesture(true)
            lastSample.current = null
            return status(stuckFor > 3500 ? 'blocked' : 'waiting')
        }
        stuckSince.current = 0

        if (!p || state === YT.ENDED || state === YT.UNSTARTED) return status('waiting')

        // Someone dragging the video's own seekbar.
        if (now > graceUntil.current) {
            if (role.current.canControl && !localPause.current && hasStarted.current && isUserSeek(lastSample.current, time, now)) {
                lastSample.current = { time, at: now }
                setAnchor(time, now)
                drift.current.reset()
                setEpoch(e => e + 1)
                command({ type: 'seek', time })
                if (authority) savePlayback()
                return status(authority ? 'host' : 'synced', authority ? null : 0)
            }
            lastSample.current = { time, at: now }
        }

        if (localPause.current) return status('detached')

        if (!isPlaying) {
            if (state === YT.PAUSED && now > graceUntil.current && Math.abs(time - anchor.current.pos) > 0.5) {
                seekPlayer(anchor.current.pos)
            }
            return status('paused')
        }

        if (state === YT.BUFFERING) {
            stalledAt.current = stalledAt.current || now
            drift.current.clearHistory()
            return status(authority ? 'host' : 'adjusting')
        }

        if (authority) {
            if (now > graceUntil.current) setAnchor(time, now)
            return status('host')
        }

        // Until the host's player has really started, "position" is only a guess.
        if (anchor.current.provisional) return status('waiting')
        const off = target() - time
        if (total > 1 && target() > total - 1) return status('synced', off)
        if (drift.current.shouldCorrect(off, now)) {
            seekPlayer(target() + drift.current.noteCorrection(now))
            return status('adjusting', off)
        }
        status(Math.abs(off) > 0.6 ? 'adjusting' : 'synced', off)
    }

    // Keep timers pointing at the latest closures without restarting them on every render.
    const live = useRef({})
    live.current = { tick, sendPing, savePlayback }
    useEffect(() => {
        if (!enabled) return
        const timers = [
            setInterval(() => live.current.tick(), TICK_MS),
            setInterval(() => live.current.sendPing(), PING_MS),
            setInterval(() => {
                if (role.current.isOwner && S.current.isPlaying) live.current.savePlayback()
            }, SAVE_PROGRESS_MS)
        ]
        return () => timers.forEach(clearInterval)
    }, [enabled])
    useEffect(() => () => {
        clearTimeout(reconcileTimer.current)
        clearTimeout(manualTimer.current)
    }, [])

    // ---- Player events ----
    /**
     * The player disagrees with the room. Shortly after one of our own commands that is just an
     * echo, so put the player right. Otherwise a person did it, so pass it on to the room.
     */
    const reconcile = (delay) => {
        clearTimeout(reconcileTimer.current)
        reconcileTimer.current = setTimeout(() => {
            const p = player()
            if (!p || localPause.current) return
            const state = p.getPlayerState()
            const wait = graceUntil.current - Date.now()
            const echo = wait > 0

            if (S.current.isPlaying && state === YT.PAUSED) {
                if (!hasStarted.current) return // autoplay was blocked, nobody pressed pause
                const total = p.getDuration?.() || 0
                if (total && p.getCurrentTime() >= total - 1) return // about to end
                if (echo) p.playVideo()
                // Phones pause video when you switch apps. That shouldn't stop the music for everyone.
                else if (role.current.canControl && !(document.hidden && onPhone())) pause()
                else setLocalPause(true)
            } else if (!S.current.isPlaying && state === YT.PLAYING) {
                if (echo) p.pauseVideo()
                else if (role.current.canControl) play()
                else {
                    p.pauseVideo()
                    notifyRef.current('The room is paused. Only people with control can start it.')
                }
            }
        }, delay)
    }

    const onPlayerPlay = () => {
        const now = Date.now()
        const firstStart = !hasStarted.current
        hasStarted.current = true
        stuckSince.current = 0
        playbackErrors.current = 0
        setNeedsGesture(false)

        if (localPause.current) {
            setLocalPause(false)
            if (S.current.isPlaying) alignToRoom()
            else player()?.pauseVideo()
            return
        }
        if (!S.current.isPlaying) return reconcile(250)

        if (role.current.isAuthority) {
            const time = player()?.getCurrentTime() ?? 0
            const behind = target() - time
            const canCatchUp = peers.length > 0 && now - lastSelfAlign.current > 20000
            if (!anchor.current.provisional && behind > 1 && canCatchUp) {
                // We stalled but the others kept going: catch up instead of pulling everyone back.
                lastSelfAlign.current = now
                alignToRoom()
            } else if (now > graceUntil.current || firstStart || stalledAt.current) {
                setAnchor(time, now)
            }
            stalledAt.current = 0
            sendPing()
        } else if (firstStart && !anchor.current.provisional) {
            alignToRoom()
        }
        stalledAt.current = 0
    }

    const onPlayerPause = () => { if (S.current.isPlaying) reconcile(700) }

    const onPlayerEnded = () => { if (role.current.isAuthority && S.current.isPlaying) next() }

    const onPlayerError = () => {
        const failed = S.current.currentVideo
        if (!role.current.isAuthority) {
            notifyRef.current('This video can’t be played here', 'error')
            return
        }
        if (++playbackErrors.current > MAX_PLAYBACK_ERRORS) {
            notifyRef.current('Several songs in a row couldn’t be played. Pick another one.', 'error')
            return
        }
        notifyRef.current(`“${failed?.title || 'This video'}” can’t be played outside YouTube. Skipping.`, 'error')
        setTimeout(() => {
            if (S.current.currentVideo?.queueItemId === failed?.queueItemId) next()
        }, 2500)
    }

    // ---- Actions ----
    const play = () => {
        if (!role.current.canControl) return
        if (!S.current.currentVideo) return playVideo(S.current.queue[0])
        const pos = player()?.getCurrentTime() ?? anchor.current.pos
        setLocalPause(false)
        applyPlay(pos, Date.now())
        command({ type: 'play', time: pos })
        savePlayback()
    }

    const pause = () => {
        if (!role.current.canControl) return
        const pos = player()?.getCurrentTime() ?? target()
        applyPause(pos)
        command({ type: 'pause', time: pos })
        savePlayback()
    }

    /** Play/pause button: controls the room, or just this device for listeners. */
    const togglePlay = () => {
        if (localPause.current) return rejoin()
        if (role.current.canControl) return S.current.isPlaying ? pause() : play()
        if (S.current.isPlaying) {
            setLocalPause(true)
            player()?.pauseVideo()
        }
    }

    const rejoin = () => {
        setLocalPause(false)
        setNeedsGesture(false)
        stuckSince.current = 0
        expectEcho()
        if (S.current.isPlaying) {
            alignToRoom()
            player()?.playVideo()
        }
        requestSync()
    }

    const seek = (time) => {
        if (!role.current.canControl || !Number.isFinite(time)) return
        applySeek(time, Date.now())
        command({ type: 'seek', time })
        savePlayback()
    }

    const playVideo = (video) => {
        if (!role.current.canControl || !video?.id) return
        const item = ensureQueueItemId(video)
        setLocalPause(false)
        applyTrack(item, { provisional: true })
        command({ type: 'play-video', video: item })
        savePlayback()
    }

    const refill = async () => {
        if (fetchingNext.current) return
        const { queue, currentVideo } = S.current
        if (queue.length === 0 && !currentVideo) return
        fetchingNext.current = true
        setIsFetchingNext(true)
        try {
            const pick = await getNextInfiniteQueueTrack({ queue, currentVideo, excludedIds: [...recommended.current] })
            if (pick && (S.current.infiniteQueue || playWhenFetched.current)) {
                recommended.current.add(pick.id)
                const item = ensureQueueItemId({ ...pick, addedByInfinite: true })
                addToQueue([item])
                if (playWhenFetched.current) playVideo(item)
            } else if (playWhenFetched.current) {
                pause()
                notifyRef.current('Couldn’t find a similar song. Add one to keep going.', 'warning')
            }
        } catch (err) {
            console.error('[Infinite queue]', err)
            if (playWhenFetched.current) pause()
        } finally {
            playWhenFetched.current = false
            fetchingNext.current = false
            setIsFetchingNext(false)
        }
    }

    const next = () => {
        if (!role.current.canControl) return
        const { queue, currentVideo, infiniteQueue } = S.current
        if (!currentVideo) return
        const idx = findCurrentIndex(queue, currentVideo)
        // If the current song was removed, whatever took its place is next.
        const upcoming = idx !== -1 ? queue[idx + 1] : queue[Math.max(0, lastIndex.current)]
        if (upcoming) {
            playVideo(upcoming)
        } else if (infiniteQueue) {
            playWhenFetched.current = true
            refill()
        } else if (S.current.isPlaying) {
            pause()
        }
    }

    const previous = () => {
        if (!role.current.canControl) return
        const { queue, currentVideo } = S.current
        const idx = findCurrentIndex(queue, currentVideo)
        const time = player()?.getCurrentTime() ?? 0
        if (idx > 0 && time < 5) playVideo(queue[idx - 1])
        else seek(0)
    }

    const addToQueue = (videos) => {
        if (!role.current.canControl) return
        const items = videos.filter(v => v?.id).map(ensureQueueItemId)
        if (items.length === 0) return
        commit({ queue: appendToQueue(S.current.queue, items) })
        if (!role.current.isAuthority) {
            items.forEach(video => unconfirmed.current.set(video.queueItemId, { video, until: Date.now() + UNCONFIRMED_MS }))
        }
        chunk(items, QUEUE_CHUNK).forEach(part => command(
            part.length === 1 ? { type: 'queue-add', video: part[0] } : { type: 'queue-add-batch', videos: part }
        ))
        save({ queue: S.current.queue })
        if (!S.current.currentVideo) playVideo(items[0])
    }

    const removeItems = (itemIds) => {
        if (!role.current.canControl) return
        const ids = [...itemIds]
        ids.forEach(id => unconfirmed.current.delete(id))
        commit({ queue: removeFromQueue(S.current.queue, ids) })
        command({ type: 'queue-remove-batch', itemIds: ids })
        save({ queue: S.current.queue })
    }

    const clearQueue = () => {
        if (!role.current.canControl) return
        unconfirmed.current.clear()
        commit({ queue: [] })
        command({ type: 'queue-clear' })
        save({ queue: [] })
    }

    const toggleInfinite = () => {
        if (!role.current.canControl) return
        const enabledNow = !S.current.infiniteQueue
        commit({ infiniteQueue: enabledNow })
        command({ type: 'infinite-queue-toggle', enabled: enabledNow })
        save({ infinite_queue: enabledNow })
    }

    const setRemote = (identity, value) => {
        if (!role.current.isAuthority) return
        const remotes = new Set(S.current.remotes)
        value ? remotes.add(identity) : remotes.delete(identity)
        commit({ remotes })
        command({ type: 'grant-remote', targetEmail: identity, value, _fromHost: true })
        save({ remote_users: [...remotes] })
    }

    const resync = () => {
        if (role.current.isAuthority) {
            sendFullState()
            notifyRef.current('Everyone is being synced to you', 'success')
            return
        }
        if (manualTimer.current) return
        setIsResyncing(true)
        drift.current.reset()
        requestSync(true)
        manualTimer.current = setTimeout(() => {
            manualTimer.current = null
            setIsResyncing(false)
            notifyRef.current('The host didn’t answer. Still trying in the background.', 'warning')
        }, 4000)
    }

    // Infinite queue: keep one song lined up. Only the authority does this, so it happens once.
    const nextUpMissing = view.currentVideo
        ? findCurrentIndex(view.queue, view.currentVideo) >= view.queue.length - 1
        : false
    useEffect(() => {
        if (isAuthority && view.infiniteQueue && nextUpMissing && view.isPlaying) refill()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isAuthority, view.infiniteQueue, view.isPlaying, nextUpMissing, view.currentVideo?.queueItemId])

    return {
        ...view,
        url: watchUrl(view.currentVideo),
        currentIndex: findCurrentIndex(view.queue, view.currentVideo),
        peers, connection, statusStore: statusStore.current,
        isRoomOwner, isOwner, isAuthority, isActingHost, actingHost, ownerAway, authorityId, canControl,
        locallyPaused, needsGesture, isResyncing, isFetchingNext, duration, epoch,
        getTime: () => player()?.getCurrentTime() ?? target(),
        sendChat: (text) => send({ type: 'chat', payload: text }),
        requestSong: (video) => send({ type: 'request-song', video }),
        play, pause, togglePlay, rejoin, seek, playVideo, next, previous,
        addToQueue, removeItems, clearQueue, toggleInfinite, setRemote, resync,
        playerEvents: {
            onPlay: onPlayerPlay, onPause: onPlayerPause, onEnded: onPlayerEnded,
            onError: onPlayerError, onDuration: setDuration
        }
    }
}
