import React from 'react'
import ReactPlayer from 'react-player/youtube'

const CONFIG = {
    youtube: {
        // No `autoplay` here: it would override `playing` and start videos in paused rooms.
        playerVars: {
            origin: window.location.origin,
            widget_referrer: window.location.origin,
            rel: 0,
            modestbranding: 1
        }
    }
}

export default function Player({ url, playing, volume, muted, playerRef, events }) {
    return (
        <ReactPlayer
            ref={playerRef}
            className="player"
            url={url}
            playing={playing}
            volume={volume}
            muted={muted}
            controls
            playsinline
            width="100%"
            height="100%"
            config={CONFIG}
            {...events}
        />
    )
}
