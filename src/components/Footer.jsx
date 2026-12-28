import React from 'react'

export default function Footer() {
    return (
        <footer className="site-foot">
            <div className="wrap">
                <p>&copy; {new Date().getFullYear()} SyncYTM. Built by WTTexe, a project by Jehan.</p>
                <a href="https://github.com/Windowstechtips/SyncYTM-Rust" target="_blank" rel="noopener noreferrer">Get the desktop app</a>
            </div>
        </footer>
    )
}
