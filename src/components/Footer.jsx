import React from 'react'
import { Download } from 'lucide-react'

export default function Footer() {
    return (
        <footer style={{
            padding: '2rem',
            textAlign: 'center',
            color: 'hsl(var(--text-muted))',
            fontSize: '0.85rem',
            marginTop: 'auto',
            width: '100%',
            borderTop: '1px solid hsla(var(--border)/0.3)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '0.75rem'
        }}>
            <img src="/logo-dark.svg" alt="SyncYTM" style={{ height: '24px', width: 'auto', opacity: 0.85 }} />
            <a
                href="https://github.com/Windowstechtips/SyncYTM-Rust"
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-ghost"
                style={{ padding: '0.35rem 0.85rem', fontSize: '0.8rem', minHeight: '30px', border: '1px solid hsla(var(--border)/0.6)', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
            >
                <Download size={14} /> Download Desktop App
            </a>
            <p>&copy; {new Date().getFullYear()} SyncYTM. Built by WTTexe a Project by Jehan.</p>
        </footer>
    )
}
