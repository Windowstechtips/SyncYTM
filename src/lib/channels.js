import { supabase } from './supabaseClient'

/**
 * supabase.channel(topic) hands back the *old* channel while it is still leaving,
 * so opening a topic straight after closing it (room → dashboard, or a reconnect)
 * would attach to a dying channel. Wait for the previous one to finish first.
 */
const leaving = new Map()

export const closeChannel = (topic, channel) => {
    const done = Promise.resolve(supabase.removeChannel(channel))
        .catch(() => { })
        .finally(() => { if (leaving.get(topic) === done) leaving.delete(topic) })
    leaving.set(topic, done)
    return done
}

export const openChannel = async (topic, options) => {
    while (leaving.has(topic)) await leaving.get(topic)
    return supabase.channel(topic, options)
}
