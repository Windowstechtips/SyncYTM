import { useCallback, useEffect, useRef, useState } from 'react'
import { openChannel, closeChannel } from '../lib/channels'
import { displayNameOf, identityOf } from '../sync/host'

/** Identifies this tab, so one person can have the room open twice. */
const SESSION_ID = crypto.randomUUID()

/** Announced in presence so clients can tell what the others support. See docs/SYNC_PROTOCOL.md */
export const PROTOCOL_VERSION = 2

const byNewest = (a, b) => (b.joined_at || 0) - (a.joined_at || 0)

/**
 * Realtime transport for a room: messages, who is here, and staying connected.
 *
 * status: 'connecting' | 'live' | 'reconnecting'
 */
export const useRoomChannel = (roomId, user, { onMessage, onPeerJoin, onConnected, onWake: onWakeUp }) => {
    const [status, setStatus] = useState('connecting')
    // `ready` turns true after the first presence sync: before that we don't know who is here.
    const [presence, setPresence] = useState({ peers: [], ready: false, otherTabLeads: false })
    const [generation, setGeneration] = useState(0)

    const channelRef = useRef(null)
    const userRef = useRef(user)
    userRef.current = user
    const handlers = useRef({})
    handlers.current = { onMessage, onPeerJoin, onConnected, onWakeUp }

    const joinedAt = useRef(0)
    const retries = useRef(0)
    const userId = user?.id

    useEffect(() => {
        if (!roomId || !userId) return
        const topic = `room:${roomId}`
        let disposed = false
        let channel = null
        let retryTimer = null
        let known = new Set()
        if (!joinedAt.current) joinedAt.current = Date.now()

        const reopen = (delay) => {
            if (disposed || retryTimer) return
            setStatus('reconnecting')
            retryTimer = setTimeout(() => setGeneration(g => g + 1), delay)
        }

        const syncPresence = () => {
            const state = channel.presenceState()
            const peers = Object.entries(state)
                .filter(([key]) => key !== userId)
                .map(([key, metas]) => {
                    const meta = [...metas].sort(byNewest)[0] || {}
                    const email = meta.user_email && meta.user_email !== 'Unknown' ? meta.user_email : key
                    return { peerId: key, userEmail: email, username: meta.username || email.split('@')[0] }
                })
            const newestOwnTab = (state[userId] || []).filter(m => m.session).sort(byNewest)[0]

            setPresence({
                peers,
                ready: true,
                otherTabLeads: Boolean(newestOwnTab && newestOwnTab.session !== SESSION_ID
                    && newestOwnTab.joined_at > joinedAt.current)
            })

            const current = new Set(peers.map(p => p.peerId))
            peers.filter(p => !known.has(p.peerId)).forEach(p => handlers.current.onPeerJoin?.(p))
            known = current
        }

        openChannel(topic, {
            config: { broadcast: { self: false }, presence: { key: userId } }
        }).then(ch => {
            if (disposed) return
            channel = ch
            channelRef.current = ch

            ch.on('presence', { event: 'sync' }, () => { if (!disposed) syncPresence() })
                .on('broadcast', { event: 'message' }, ({ payload }) => {
                    if (disposed || !payload?.data?.type) return
                    if (payload.target && payload.target !== userId) return
                    if (payload.sender === userId && (!payload.session || payload.session === SESSION_ID)) return
                    handlers.current.onMessage?.(payload.data, {
                        id: payload.sender,
                        email: payload.senderEmail || payload.sender,
                        name: payload.senderName || payload.senderEmail || 'Guest'
                    })
                })
                .subscribe((state) => {
                    if (disposed) return
                    if (state === 'SUBSCRIBED') {
                        retries.current = 0
                        setStatus('live')
                        ch.track({
                            user_email: identityOf(userRef.current),
                            username: displayNameOf(userRef.current),
                            session: SESSION_ID,
                            joined_at: joinedAt.current,
                            protocol: PROTOCOL_VERSION
                        })
                        handlers.current.onConnected?.()
                    } else if (state === 'CLOSED') {
                        // Closed by the server: the client library won't rejoin on its own.
                        reopen(Math.min(15000, 1000 * 2 ** retries.current++))
                    } else {
                        // Errors and timeouts are retried by the client library.
                        setStatus('reconnecting')
                    }
                })
        })

        // Laptops waking up and networks coming back shouldn't have to wait for a retry timer.
        const onWake = () => {
            if (document.hidden || !channel) return
            if (channel.state === 'joined') handlers.current.onWakeUp?.()
            else if (channel.state !== 'joining') reopen(0)
        }
        const onOffline = () => setStatus('reconnecting')
        document.addEventListener('visibilitychange', onWake)
        window.addEventListener('online', onWake)
        window.addEventListener('offline', onOffline)

        return () => {
            disposed = true
            clearTimeout(retryTimer)
            document.removeEventListener('visibilitychange', onWake)
            window.removeEventListener('online', onWake)
            window.removeEventListener('offline', onOffline)
            if (channelRef.current === channel) channelRef.current = null
            if (channel) closeChannel(topic, channel)
        }
    }, [roomId, userId, generation])

    /** Returns false when we're offline: stale commands must not be delivered later. */
    const send = useCallback((data, target) => {
        const channel = channelRef.current
        if (!channel || channel.state !== 'joined') return false
        const me = userRef.current
        channel.send({
            type: 'broadcast',
            event: 'message',
            payload: {
                sender: me.id,
                senderEmail: identityOf(me),
                senderName: displayNameOf(me),
                session: SESSION_ID,
                ...(target ? { target } : {}),
                data
            }
        })
        return true
    }, [])

    return { status, send, ...presence }
}
