import React, { useEffect, useRef, useState } from 'react'
import { Send } from 'lucide-react'

export default function ChatPanel({ messages, onSend }) {
    const [text, setText] = useState('')
    const listRef = useRef(null)
    const pinned = useRef(true)

    // Follow new messages, unless the person has scrolled up to read.
    useEffect(() => {
        if (pinned.current) listRef.current.scrollTop = listRef.current.scrollHeight
    }, [messages])

    const submit = (e) => {
        e.preventDefault()
        const message = text.trim()
        if (!message) return
        pinned.current = true
        if (onSend(message)) setText('')
    }

    return (
        <>
            <div
                className="chat" ref={listRef} role="log" aria-label="Chat messages"
                onScroll={e => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60 }}
            >
                {messages.length === 0 && (
                    <div className="empty"><h3>No messages yet</h3><p>Only people in the room right now will see what you write.</p></div>
                )}
                {messages.map((m, i) => (
                    <div key={m.id} className={`msg ${m.mine ? 'is-mine' : ''}`}>
                        {messages[i - 1]?.senderId !== m.senderId && !m.mine && <span className="msg-name">{m.name}</span>}
                        <p>{m.text}</p>
                    </div>
                ))}
            </div>
            <form className="chat-form" onSubmit={submit}>
                <input className="input" value={text} onChange={e => setText(e.target.value)} placeholder="Message the room" aria-label="Message the room" maxLength={1000} />
                <button className="btn btn-primary btn-square" disabled={!text.trim()} aria-label="Send message"><Send size={18} /></button>
            </form>
        </>
    )
}
