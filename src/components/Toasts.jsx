import React, { useCallback, useRef, useState } from 'react'

/** const { toasts, notify } = useToasts();  notify('Saved', 'success') */
export const useToasts = () => {
    const [toasts, setToasts] = useState([])
    const nextId = useRef(0)

    const notify = useCallback((text, tone = 'info') => {
        const id = nextId.current++
        // Repeating a message refreshes it instead of stacking copies.
        setToasts(prev => [...prev.filter(t => t.text !== text), { id, text, tone }].slice(-3))
        setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), tone === 'error' ? 6000 : 3500)
    }, [])

    return { toasts, notify }
}

export default function Toasts({ toasts }) {
    return (
        <div className="toasts" role="status" aria-live="polite">
            {toasts.map(t => <div key={t.id} className={`toast toast-${t.tone}`}>{t.text}</div>)}
        </div>
    )
}
