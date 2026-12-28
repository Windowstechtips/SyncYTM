/** Queue helpers shared by the room engine. */

let counter = 0
const newItemId = (videoId) =>
    `${videoId}-${Date.now()}-${(counter++).toString(36)}${Math.random().toString(36).slice(2, 7)}`

export const ensureQueueItemId = (video) =>
    !video || video.queueItemId ? video : { ...video, queueItemId: newItemId(video.id) }

/** Drop malformed entries and guarantee every row has its own id. */
export const normalizeQueue = (queue) => {
    const seen = new Set()
    return (Array.isArray(queue) ? queue : [])
        .filter(v => v && typeof v.id === 'string' && v.id)
        .map((v, idx) => {
            // Stable fallback id: every client that normalizes the same list gets the same ids.
            let key = v.queueItemId || `${v.id}-${idx}`
            if (seen.has(key)) key = `${key}~${idx}`
            seen.add(key)
            return key === v.queueItemId ? v : { ...v, queueItemId: key }
        })
}

/** Append items, skipping rows that are already present (messages can repeat). */
export const appendToQueue = (queue, videos) => {
    const seen = new Set(queue.map(v => v.queueItemId))
    const added = []
    for (const raw of videos || []) {
        if (!raw?.id) continue
        const item = ensureQueueItemId(raw)
        if (seen.has(item.queueItemId)) continue
        seen.add(item.queueItemId)
        added.push(item)
    }
    return added.length ? [...queue, ...added] : queue
}

export const removeFromQueue = (queue, itemIds) => {
    const ids = new Set(itemIds)
    return queue.filter(v => !ids.has(v.queueItemId))
}

/**
 * Index of the current track, or -1 when it is no longer queued.
 * A row id that was removed must not fall through to a different row with the same video.
 */
export const findCurrentIndex = (queue, current) => {
    if (!current) return -1
    return queue.findIndex(v => (current.queueItemId
        ? v.queueItemId === current.queueItemId
        : v.id === current.id))
}

export const chunk = (list, size) => {
    const out = []
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
    return out
}
