const API_KEY = import.meta.env.VITE_YOUTUBE_API_KEY
const BASE_URL = 'https://www.googleapis.com/youtube/v3'

/**
 * Decodes HTML entities from YouTube API responses (e.g. &#39; → ', &amp; → &).
 * Uses a textarea element so the browser handles all entity types natively.
 */
const decodeHtmlEntities = (str) => {
    if (!str) return str
    const txt = document.createElement('textarea')
    txt.innerHTML = str
    return txt.value
}

const toVideo = (id, snippet) => ({
    id,
    title: decodeHtmlEntities(snippet?.title || 'Untitled'),
    channel: decodeHtmlEntities(snippet?.channelTitle || ''),
    thumbnail: snippet?.thumbnails?.medium?.url || snippet?.thumbnails?.default?.url || `https://i.ytimg.com/vi/${id}/mqdefault.jpg`
})

/** Video id from any YouTube / YouTube Music link, or null if the text isn't one. */
export const extractVideoId = (text) => {
    const match = (text || '').trim().match(
        /^(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|shorts\/|live\/|embed\/))([\w-]{11})/i
    )
    return match ? match[1] : null
}

/** Search by text, or look up a pasted link (which costs 1 quota unit instead of 100). */
export const searchYoutube = async (query) => {
    const text = (query || '').trim()
    if (!text) return []
    if (!API_KEY) throw new Error('Search isn’t set up: the YouTube API key is missing.')

    const videoId = extractVideoId(text)
    const url = videoId
        ? `${BASE_URL}/videos?part=snippet&id=${videoId}&key=${API_KEY}`
        : `${BASE_URL}/search?part=snippet&maxResults=15&q=${encodeURIComponent(text)}&type=video&videoEmbeddable=true&key=${API_KEY}`

    let data
    try {
        data = await (await fetch(url)).json()
    } catch {
        throw new Error('Couldn’t reach YouTube. Check your connection and try again.')
    }
    if (data.error) {
        const reason = data.error.errors?.[0]?.reason || ''
        throw new Error(/quota|limit/i.test(reason)
            ? 'YouTube search has hit its daily limit. Pasting a video link still works.'
            : `YouTube search failed: ${decodeHtmlEntities(data.error.message).replace(/<[^>]+>/g, '')}`)
    }
    return (data.items || [])
        .map(item => toVideo(videoId || item.id?.videoId, item.snippet))
        .filter(v => v.id)
}

/**
 * Extract playlist ID from various YouTube URL formats
 * Supports:
 * - https://www.youtube.com/playlist?list=...
 * - https://music.youtube.com/playlist?list=...
 * - https://youtube.com/playlist?list=...
 * - Direct playlist ID
 */
export const extractPlaylistId = (url) => {
    if (!url) return null

    // If it's already just a playlist ID (alphanumeric and some special chars)
    if (/^[a-zA-Z0-9_-]+$/.test(url.trim())) {
        return url.trim()
    }

    try {
        const urlObj = new URL(url)
        const listParam = urlObj.searchParams.get('list')
        return listParam
    } catch (error) {
        // Not a valid URL, return null
        return null
    }
}

/**
 * Fetch all videos from a YouTube playlist
 * Note: Playlists must be public or unlisted to be accessible
 */
export const getPlaylistItems = async (playlistUrl) => {
    if (!API_KEY) {
        console.error("Missing YouTube API Key")
        throw new Error("YouTube API Key is not configured")
    }

    const playlistId = extractPlaylistId(playlistUrl)
    if (!playlistId) {
        throw new Error("Invalid playlist URL or ID")
    }

    try {
        let allItems = []
        let nextPageToken = null
        let playlistTitle = 'Playlist'

        // Fetch playlist details first
        const playlistResponse = await fetch(
            `${BASE_URL}/playlists?part=snippet&id=${playlistId}&key=${API_KEY}`
        )
        const playlistData = await playlistResponse.json()

        if (playlistData.error) {
            if (playlistData.error.code === 404) {
                throw new Error("Playlist not found. Make sure it's public or unlisted.")
            }
            throw new Error(playlistData.error.message)
        }

        if (playlistData.items && playlistData.items.length > 0) {
            playlistTitle = playlistData.items[0].snippet.title
        }

        // Fetch all playlist items (paginated)
        do {
            const url = `${BASE_URL}/playlistItems?part=snippet&maxResults=50&playlistId=${playlistId}&key=${API_KEY}${nextPageToken ? `&pageToken=${nextPageToken}` : ''}`
            const response = await fetch(url)
            const data = await response.json()

            if (data.error) {
                if (data.error.code === 404) {
                    throw new Error("Playlist not found or is private. Make sure it's public or unlisted.")
                }
                throw new Error(data.error.message)
            }

            if (data.items) {
                allItems = allItems.concat(data.items)
            }

            nextPageToken = data.nextPageToken
        } while (nextPageToken)

        // Filter out deleted/private videos and format the results
        const videos = allItems
            .filter(item => item.snippet.title !== 'Private video' && item.snippet.title !== 'Deleted video')
            .map(item => ({
                id: item.snippet.resourceId.videoId,
                title: decodeHtmlEntities(item.snippet.title),
                channel: decodeHtmlEntities(item.snippet.videoOwnerChannelTitle || item.snippet.channelTitle),
                thumbnail: item.snippet.thumbnails?.medium?.url || item.snippet.thumbnails?.default?.url
            }))

        return {
            title: playlistTitle,
            videos
        }
    } catch (error) {
        console.error('YouTube Playlist Error:', error)
        throw error
    }
}

// ============================================================================
// Infinite Queue: Whole-Queue Taste Profiling & Smart Recommendation Engine
// ============================================================================

const videoDetailsCache = new Map()
const infinitePoolState = {
    candidates: [],
    seedIds: new Set(),
    picksSinceFetch: 0,
    lastFetchedAt: 0
}

const NOISE_PATTERNS = [
    /\(official\s*(music\s*)?(video|audio|lyric\s*video|visualizer)\)/gi,
    /\[official\s*(music\s*)?(video|audio|lyric\s*video|visualizer)\]/gi,
    /\(lyrics?\)/gi,
    /\[lyrics?\]/gi,
    /\(hd\)|\(hq\)|\[hd\]|\[hq\]|\(4k\)/gi,
    /\((feat\.?|ft\.?)\s+[^)]+\)/gi,
    /\[(feat\.?|ft\.?)\s+[^\]]+\]/gi
]

const STYLE_KEYWORDS = [
    'lofi', 'lo-fi', 'acoustic', 'remix', 'live', 'instrumental',
    'sped up', 'slowed', 'reverb', 'phonk', 'synthwave', 'indie',
    'acoustic', 'unplugged', 'cover', 'kpop', 'jpop', 'anime', 'chill'
]

const SPAM_TITLE_PATTERNS = [
    /\bfull\s*album\b/i,
    /\b\d+\s*hours?\b/i,
    /\bhour\s*loop\b/i,
    /\breaction\b/i,
    /\btutorial\b/i,
    /\bkaraoke\b/i,
    /\bcompilation\b/i,
    /\bmegamix\b/i
]

const parseIsoDurationToSec = (iso) => {
    if (!iso || typeof iso !== 'string') return 0
    const match = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/)
    if (!match) return 0
    const hours = parseInt(match[1] || '0', 10)
    const mins = parseInt(match[2] || '0', 10)
    const secs = parseInt(match[3] || '0', 10)
    return hours * 3600 + mins * 60 + secs
}

const cleanTrackTitle = (title) => {
    if (!title) return ''
    let cleaned = title
    for (const pattern of NOISE_PATTERNS) {
        cleaned = cleaned.replace(pattern, '')
    }
    return cleaned.replace(/\s+/g, ' ').trim()
}

const cleanChannelName = (channel) => {
    if (!channel) return ''
    return channel
        .replace(/\s*-\s*Topic$/i, '')
        .replace(/VEVO$/i, '')
        .replace(/\s*Official$/i, '')
        .trim()
}

const extractArtistAndTitle = (video) => {
    const cleanedTitle = cleanTrackTitle(video?.title || '')
    const cleanedChannel = cleanChannelName(video?.channel || '')

    // Many music uploads use "Artist - Song Title"
    const dashMatch = cleanedTitle.match(/^(.+?)\s+[-–—]\s+(.+)$/)
    if (dashMatch) {
        return {
            artist: dashMatch[1].trim(),
            songTitle: dashMatch[2].trim()
        }
    }
    return {
        artist: cleanedChannel,
        songTitle: cleanedTitle
    }
}

const normalizeForDedup = (str) => {
    return (str || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
}

const buildTrackFingerprint = (video) => {
    const { artist, songTitle } = extractArtistAndTitle(video)
    const normTitle = normalizeForDedup(songTitle)
    const normArtist = normalizeForDedup(artist)
    return normArtist ? `${normArtist}::${normTitle}` : normTitle
}

const extractTopicLabel = (topicUrl) => {
    if (!topicUrl) return ''
    const parts = topicUrl.split('/')
    return (parts[parts.length - 1] || '').replace(/_/g, ' ').toLowerCase()
}

/**
 * Fetch snippet, topicDetails, and contentDetails for up to 50 video IDs per call (1 quota unit).
 */
const fetchVideoDetailsBatch = async (videoIds) => {
    const uniqueIds = Array.from(new Set(videoIds.filter(Boolean)))
    const missingIds = uniqueIds.filter(id => !videoDetailsCache.has(id))

    for (let i = 0; i < missingIds.length; i += 50) {
        const chunk = missingIds.slice(i, i + 50)
        try {
            const url = `${BASE_URL}/videos?part=snippet,topicDetails,contentDetails&id=${chunk.join(',')}&key=${API_KEY}`
            const res = await fetch(url)
            const data = await res.json()
            if (data.error) {
                console.warn('[InfiniteQueue] videos.list error:', data.error.message)
                continue
            }
            for (const item of (data.items || [])) {
                videoDetailsCache.set(item.id, {
                    id: item.id,
                    title: decodeHtmlEntities(item.snippet?.title || ''),
                    channel: decodeHtmlEntities(item.snippet?.channelTitle || ''),
                    channelId: item.snippet?.channelId || '',
                    tags: (item.snippet?.tags || []).map(t => t.toLowerCase()),
                    categoryId: item.snippet?.categoryId || '',
                    topicCategories: (item.topicDetails?.topicCategories || []).map(extractTopicLabel).filter(Boolean),
                    durationSec: parseIsoDurationToSec(item.contentDetails?.duration)
                })
            }
        } catch (err) {
            console.warn('[InfiniteQueue] Failed to fetch video details batch:', err)
        }
    }

    const result = new Map()
    for (const id of uniqueIds) {
        if (videoDetailsCache.has(id)) {
            result.set(id, videoDetailsCache.get(id))
        }
    }
    return result
}

/**
 * Build a weighted taste profile across the entire queue (not just the last song).
 */
const buildQueueProfile = (queue, currentVideo, detailsMap) => {
    const items = Array.isArray(queue) && queue.length > 0
        ? queue
        : (currentVideo ? [currentVideo] : [])

    const artistWeights = new Map()
    const topicWeights = new Map()
    const tagWeights = new Map()
    const styleCounts = new Map()
    const durations = []
    let musicCategoryCount = 0

    const currentIdx = currentVideo
        ? items.findIndex(v => (v.queueItemId && currentVideo.queueItemId) ? v.queueItemId === currentVideo.queueItemId : v.id === currentVideo.id)
        : -1

    items.forEach((video, idx) => {
        // Base weight 1.0 across the whole queue, plus a boost for songs near/after current position
        let weight = 1.0
        if (currentIdx !== -1) {
            const dist = Math.abs(idx - currentIdx)
            if (dist <= 2) weight += 0.8
            else if (idx > currentIdx) weight += 0.3
        } else if (idx >= items.length - 3) {
            weight += 0.5
        }

        const { artist, songTitle } = extractArtistAndTitle(video)
        const normArtist = normalizeForDedup(artist)
        if (normArtist) {
            artistWeights.set(normArtist, (artistWeights.get(normArtist) || 0) + weight)
        }

        const lowerFull = `${songTitle} ${video.title || ''}`.toLowerCase()
        for (const kw of STYLE_KEYWORDS) {
            if (lowerFull.includes(kw)) {
                styleCounts.set(kw, (styleCounts.get(kw) || 0) + 1)
            }
        }

        const details = detailsMap.get(video.id)
        if (details) {
            if (details.categoryId === '10') musicCategoryCount++
            if (details.durationSec > 0) durations.push(details.durationSec)

            for (const topic of details.topicCategories) {
                if (topic === 'music') continue // Too generic
                topicWeights.set(topic, (topicWeights.get(topic) || 0) + weight)
            }

            // Use top 12 tags per track to avoid tag-spamming videos skewing the profile
            for (const tag of details.tags.slice(0, 12)) {
                if (tag.length < 3) continue
                tagWeights.set(tag, (tagWeights.get(tag) || 0) + weight)
            }
        }
    })

    durations.sort((a, b) => a - b)
    const medianDuration = durations.length > 0
        ? durations[Math.floor(durations.length / 2)]
        : 210

    const topArtists = Array.from(artistWeights.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([name]) => name)

    const topTopics = Array.from(topicWeights.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([topic]) => topic)

    const topTags = Array.from(tagWeights.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([tag]) => tag)

    // Recent artists (last 3 tracks around/before end) to prevent back-to-back artist spam
    const recentSlice = items.slice(-3)
    const recentArtists = recentSlice.map(v => normalizeForDedup(extractArtistAndTitle(v).artist)).filter(Boolean)

    return {
        items,
        artistWeights,
        topicWeights,
        tagWeights,
        styleCounts,
        topArtists,
        topTopics,
        topTags,
        recentArtists,
        medianDuration,
        isMostlyMusic: detailsMap.size === 0 || (musicCategoryCount / Math.max(1, detailsMap.size)) >= 0.5
    }
}

const buildSearchQueries = (profile, currentVideo) => {
    const queries = []
    const lastTrack = profile.items[profile.items.length - 1] || currentVideo
    const lastInfo = lastTrack ? extractArtistAndTitle(lastTrack) : { artist: '', songTitle: '' }

    const topTopic = profile.topTopics[0] || ''
    const topTag = profile.topTags.find(t => !profile.topArtists.some(a => t.includes(a))) || ''
    const genreHint = topTopic || topTag || 'music'

    // Query 1: Core queue vibe (top artists + dominant genre/tag)
    if (profile.topArtists.length >= 2) {
        queries.push(`${profile.topArtists[0]} ${profile.topArtists[1]} ${genreHint}`)
    } else if (profile.topArtists.length === 1) {
        queries.push(`${profile.topArtists[0]} ${genreHint} songs`)
    }

    // Query 2: Smooth transition from current/last track blended with queue genre
    if (lastInfo.artist) {
        const q2 = `${lastInfo.artist} ${topTopic || topTag || lastInfo.songTitle} mix`.trim()
        if (!queries.includes(q2)) queries.push(q2)
    }

    // Query 3: Discovery query from queue topics/tags if available
    const discoveryTerms = [...profile.topTopics.slice(0, 2), ...profile.topTags.slice(0, 2)]
        .filter(Boolean)
        .slice(0, 3)
    if (discoveryTerms.length > 0 && queries.length < 3) {
        const q3 = `${discoveryTerms.join(' ')} official audio`
        if (!queries.includes(q3)) queries.push(q3)
    }

    // Fallback if queue has minimal metadata
    if (queries.length === 0 && lastTrack?.title) {
        queries.push(`${cleanTrackTitle(lastTrack.title)} music`)
    }

    return queries.slice(0, 2) // Keep to 2 search calls per refill to conserve YouTube API quota
}

const scoreCandidate = (candidate, details, profile) => {
    const titleLower = (candidate.title || '').toLowerCase()
    const { artist, songTitle } = extractArtistAndTitle(candidate)
    const normArtist = normalizeForDedup(artist)

    // Hard filters for spam/non-track videos
    for (const pattern of SPAM_TITLE_PATTERNS) {
        const queueHasPattern = profile.items.some(v => pattern.test(v.title || ''))
        if (pattern.test(titleLower) && !queueHasPattern) {
            return -1000
        }
    }

    if (details?.durationSec > 0) {
        const minAllowed = profile.medianDuration < 90 ? 20 : 60
        const maxAllowed = profile.medianDuration > 600 ? 3600 : 720
        if (details.durationSec < minAllowed || details.durationSec > maxAllowed) {
            return -1000
        }
    }

    let score = 0

    // 1. Topic / Genre overlap (0 - 35 pts)
    if (details?.topicCategories?.length) {
        let topicScore = 0
        for (const topic of details.topicCategories) {
            if (profile.topicWeights.has(topic)) {
                topicScore += Math.min(15, profile.topicWeights.get(topic) * 5)
            }
        }
        score += Math.min(35, topicScore)
    }

    // 2. Tag overlap (0 - 30 pts)
    if (details?.tags?.length) {
        let tagScore = 0
        for (const tag of details.tags.slice(0, 15)) {
            if (profile.tagWeights.has(tag)) {
                tagScore += Math.min(8, profile.tagWeights.get(tag) * 2.5)
            }
        }
        score += Math.min(30, tagScore)
    }

    // 3. Artist affinity + diversity balance
    if (normArtist && profile.artistWeights.has(normArtist)) {
        score += Math.min(18, profile.artistWeights.get(normArtist) * 6)
    }
    const lastArtist = profile.recentArtists[profile.recentArtists.length - 1]
    if (normArtist && lastArtist && normArtist === lastArtist) {
        score -= 22 // Avoid playing the exact same artist back-to-back
    } else if (normArtist && profile.recentArtists.includes(normArtist)) {
        score -= 10
    }

    // 4. Duration fit (0 - 10 pts)
    if (details?.durationSec > 0 && profile.medianDuration > 0) {
        const diffRatio = Math.abs(details.durationSec - profile.medianDuration) / profile.medianDuration
        if (diffRatio <= 0.35) score += 10
        else if (diffRatio <= 0.65) score += 5
    }

    // 5. Music category & Official/Topic channel bonus
    if (details?.categoryId === '10') score += 8
    const rawChannel = (candidate.channel || '').toLowerCase()
    if (rawChannel.includes('- topic') || rawChannel.includes('vevo') || rawChannel.includes('official')) {
        score += 6
    }

    // 6. Style keyword alignment
    const fullLower = `${songTitle} ${titleLower}`
    for (const kw of STYLE_KEYWORDS) {
        if (fullLower.includes(kw)) {
            if (profile.styleCounts.has(kw)) {
                score += 8
            } else if (kw === 'sped up' || kw === 'slowed' || kw === 'remix') {
                score -= 8
            }
        }
    }

    return score
}

/**
 * Pick the best next recommendation for Infinite Queue based on the whole queue.
 */
export const getNextInfiniteQueueTrack = async ({ queue = [], currentVideo = null, excludedIds = [] }) => {
    if (!API_KEY) {
        console.error('Missing YouTube API Key')
        return null
    }

    const baseItems = queue.length > 0 ? queue : (currentVideo ? [currentVideo] : [])
    if (baseItems.length === 0) return null

    const excludedSet = new Set([
        ...excludedIds,
        ...baseItems.map(v => v.id).filter(Boolean),
        ...(currentVideo?.id ? [currentVideo.id] : [])
    ])
    const existingFingerprints = new Set(baseItems.map(buildTrackFingerprint).filter(Boolean))
    if (currentVideo) {
        existingFingerprints.add(buildTrackFingerprint(currentVideo))
    }

    // Enrich queue items (1 quota unit per 50 uncached items)
    const queueIds = baseItems.map(v => v.id).filter(Boolean).slice(-30)
    const queueDetails = await fetchVideoDetailsBatch(queueIds)
    const profile = buildQueueProfile(baseItems, currentVideo, queueDetails)

    const currentQueueIds = new Set(baseItems.map(v => v.id).filter(Boolean))

    // Helper to pick best valid candidate from a list
    const pickBestFromPool = (candidates) => {
        const scored = []
        for (const cand of candidates) {
            if (!cand?.id || excludedSet.has(cand.id)) continue
            if (existingFingerprints.has(buildTrackFingerprint(cand))) continue
            const details = videoDetailsCache.get(cand.id)
            const s = scoreCandidate(cand, details, profile)
            if (s > -500) {
                scored.push({ cand, score: s })
            }
        }
        scored.sort((a, b) => b.score - a.score)
        return scored
    }

    // 1. Try cached pool first if queue still overlaps with the seed queue & we haven't over-used it
    let seedOverlap = 0
    for (const sid of infinitePoolState.seedIds) {
        if (currentQueueIds.has(sid)) seedOverlap++
    }
    const overlapRatio = infinitePoolState.seedIds.size > 0
        ? seedOverlap / infinitePoolState.seedIds.size
        : 0

    if (
        infinitePoolState.candidates.length > 0 &&
        overlapRatio >= 0.5 &&
        infinitePoolState.picksSinceFetch < 5 &&
        Date.now() - infinitePoolState.lastFetchedAt < 1000 * 60 * 15
    ) {
        const rankedCached = pickBestFromPool(infinitePoolState.candidates)
        if (rankedCached.length > 0) {
            const best = rankedCached[0].cand
            infinitePoolState.candidates = rankedCached.slice(1).map(x => x.cand)
            infinitePoolState.picksSinceFetch += 1
            return best
        }
    }

    // 2. Fetch fresh candidates using whole-queue search queries
    const queries = buildSearchQueries(profile, currentVideo)
    const searchResponses = await Promise.all(
        queries.map(async (q) => {
            try {
                const categoryParam = profile.isMostlyMusic ? '&videoCategoryId=10' : ''
                const url = `${BASE_URL}/search?part=snippet&maxResults=15&q=${encodeURIComponent(q)}&type=video${categoryParam}&key=${API_KEY}`
                const res = await fetch(url)
                const data = await res.json()
                if (data.error) {
                    console.warn('[InfiniteQueue] search.list error:', data.error.message)
                    return []
                }
                return (data.items || []).map(item => ({
                    id: item.id?.videoId,
                    title: decodeHtmlEntities(item.snippet?.title || ''),
                    channel: decodeHtmlEntities(item.snippet?.channelTitle || ''),
                    thumbnail: item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url || ''
                })).filter(v => v.id)
            } catch (err) {
                console.warn('[InfiniteQueue] Search fetch error:', err)
                return []
            }
        })
    )

    // Deduplicate search results
    const candidateMap = new Map()
    for (const list of searchResponses) {
        for (const item of list) {
            if (!excludedSet.has(item.id) && !candidateMap.has(item.id)) {
                candidateMap.set(item.id, item)
            }
        }
    }

    const rawCandidates = Array.from(candidateMap.values())
    if (rawCandidates.length === 0) return null

    // Enrich all candidates in a single 1-unit batch call
    await fetchVideoDetailsBatch(rawCandidates.map(c => c.id))

    const ranked = pickBestFromPool(rawCandidates)
    if (ranked.length === 0) return null

    const winner = ranked[0].cand
    infinitePoolState.candidates = ranked.slice(1).map(x => x.cand)
    infinitePoolState.seedIds = new Set(baseItems.slice(-10).map(v => v.id).filter(Boolean))
    infinitePoolState.picksSinceFetch = 1
    infinitePoolState.lastFetchedAt = Date.now()

    return winner
}
