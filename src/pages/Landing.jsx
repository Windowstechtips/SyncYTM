import React from 'react'
import { Link, Navigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import Footer from '../components/Footer'
import { Avatar } from '../components/room/PeoplePanel'

// One fixed waveform, shared by all three listeners because they hear the same song.
const BARS = Array.from({ length: 80 }, (_, i) =>
    6 + Math.abs(Math.sin(i * 0.55) * 15 + Math.sin(i * 0.21 + 1) * 12 + Math.sin(i * 1.7) * 6))

const LISTENERS = [
    { name: 'Amaya', from: '-22%' },
    { name: 'Jonas', from: '16%' },
    { name: 'Priya', from: '-8%' }
]

export default function Landing() {
    const { user } = useAuth()
    if (user) return <Navigate to="/dashboard" replace />

    return (
        <>
            <div className="wrap">
                <nav className="site-head">
                    <img src="/logo-dark.svg" alt="SyncYTM" />
                    <span className="spacer" />
                    <Link className="btn btn-quiet" to="/auth">Sign in</Link>
                </nav>

                <header className="hero">
                    <div>
                        <h1>Press play once. Everyone hears it.</h1>
                        <p>Make a room, send the link, and listen to YouTube with your friends at the same moment, wherever they are.</p>
                        <div className="row">
                            <Link className="btn btn-primary" to="/auth">Start listening</Link>
                            <a className="btn btn-outline" href="https://github.com/Windowstechtips/SyncYTM-Rust" target="_blank" rel="noopener noreferrer">Get the desktop app</a>
                        </div>
                    </div>
                    <div className="lineup" aria-hidden="true">
                        {LISTENERS.map(({ name, from }) => (
                            <div key={name} className="lineup-row">
                                <Avatar id={name} name={name} />
                                <div className="lineup-wave">
                                    <svg viewBox="0 0 400 44" preserveAspectRatio="none" style={{ '--from': from }}>
                                        {BARS.map((h, i) => <rect key={i} x={i * 5} y={22 - h / 2} width="3" height={h} rx="1.5" fill="currentColor" />)}
                                    </svg>
                                </div>
                            </div>
                        ))}
                    </div>
                </header>

                <section className="how">
                    <div><h2>One shared queue</h2><p>Search for songs, paste a link, or bring in a whole playlist. It can keep adding similar songs when you run out.</p></div>
                    <div><h2>You choose who drives</h2><p>Give friends control of playback and the queue. Everyone else can send song requests.</p></div>
                    <div><h2>Come and go freely</h2><p>Join halfway through a song and you land at the right second. If the host leaves, someone else takes over.</p></div>
                </section>
            </div>
            <Footer />
        </>
    )
}
