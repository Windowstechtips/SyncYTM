/** Who is in charge of the room, and who may control it. */

/** Guests have no email, so fall back to their id: it must be unique per person. */
export const identityOf = (user) => user?.email || user?.id || ''

export const displayNameOf = (user) =>
    user?.user_metadata?.username || user?.email?.split('@')[0] || 'Guest'

/**
 * Choose the stand-in while the owner is away. Every client must reach the same
 * answer, so compare raw strings (the desktop app does too), not locale order.
 */
export const electActingHost = (members, hostId, remotes) => {
    const candidates = members.filter(m => m.peerId !== hostId)
    if (candidates.length === 0) return null
    const trusted = candidates.filter(m => remotes.has(m.userEmail))
    const pool = trusted.length > 0 ? trusted : candidates
    return pool.reduce((a, b) => (b.peerId < a.peerId ? b : a))
}
