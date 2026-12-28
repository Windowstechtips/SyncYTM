import { useEffect, useState } from 'react'
import { openChannel, closeChannel } from '../lib/channels'

const TOPIC = 'public:rooms_global'

const useGlobalChannel = (enabled, setup, deps) => {
    useEffect(() => {
        if (!enabled) return
        let disposed = false
        let channel = null

        openChannel(TOPIC).then(ch => {
            if (disposed) return
            channel = ch
            setup(ch)
        })

        return () => {
            disposed = true
            if (channel) closeChannel(TOPIC, channel)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [enabled, ...deps])
}

/** Live number of people per room, for the dashboard. */
export const useRoomCounts = () => {
    const [counts, setCounts] = useState({})

    useGlobalChannel(true, (channel) => {
        channel
            .on('presence', { event: 'sync' }, () => {
                // Count people, not connections: one person may have several tabs open.
                const people = {}
                Object.values(channel.presenceState()).flat().forEach(({ room_id, user_id, presence_ref }) => {
                    if (!room_id) return
                    people[room_id] = people[room_id] || new Set()
                    people[room_id].add(user_id || presence_ref)
                })
                setCounts(Object.fromEntries(Object.entries(people).map(([id, set]) => [id, set.size])))
            })
            .subscribe()
    }, [])

    return counts
}

/** Announce that this person is in a room. Pass a null roomId to stay hidden. */
export const useTrackRoomPresence = (roomId, userId) => {
    useGlobalChannel(Boolean(roomId && userId), (channel) => {
        channel.subscribe((status) => {
            if (status === 'SUBSCRIBED') {
                channel.track({ room_id: roomId, user_id: userId, online_at: new Date().toISOString() })
            }
        })
    }, [roomId, userId])
}
