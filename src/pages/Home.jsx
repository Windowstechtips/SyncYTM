import React, { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Lock, Music, Pencil, Plus, Trash2 } from 'lucide-react'
import { supabase } from '../lib/supabaseClient'
import { useAuth } from '../context/AuthContext'
import { containsBadWords } from '../lib/badWords'
import { displayNameOf } from '../sync/host'
import { useRoomCounts } from '../hooks/useGlobalPresence'
import Footer from '../components/Footer'
import Modal from '../components/Modal'
import Toasts, { useToasts } from '../components/Toasts'

// Leaves out queues (large) and passwords (nobody else's business).
const COLUMNS = 'id, name, host_id, is_private, current_video, created_at'

const pick = ({ id, name, host_id, is_private, current_video, created_at }) =>
    ({ id, name, host_id, is_private, current_video, created_at })

export default function Home() {
    const { user, signOut, isGuest } = useAuth()
    const navigate = useNavigate()
    const counts = useRoomCounts()
    const { toasts, notify } = useToasts()

    const [rooms, setRooms] = useState(null)
    const [failed, setFailed] = useState(false)
    const [dialog, setDialog] = useState(null) // { type: 'create' | 'edit' | 'delete' | 'profile', room? }

    const load = useCallback(async () => {
        const { data, error } = await supabase.from('rooms').select(COLUMNS).order('created_at', { ascending: false })
        setFailed(Boolean(error))
        if (data) setRooms(data)
    }, [])

    useEffect(() => {
        load()
        // Active rooms save their position constantly, so apply each change here instead of reloading the list.
        const channel = supabase
            .channel(`rooms-list-${crypto.randomUUID()}`)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'rooms' }, ({ eventType, new: row, old }) => {
                setRooms(prev => {
                    if (!prev) return prev
                    if (eventType === 'DELETE') return prev.filter(r => r.id !== old.id)
                    const next = pick(row)
                    const index = prev.findIndex(r => r.id === next.id)
                    if (index === -1) return [next, ...prev]
                    const before = prev[index]
                    // Very long queues can be cut from the change message, leaving fields undefined.
                    Object.keys(next).forEach(k => { if (next[k] === undefined) next[k] = before[k] })
                    if (before.name === next.name && before.is_private === next.is_private && before.current_video?.id === next.current_video?.id) return prev
                    return prev.map(r => (r.id === next.id ? next : r))
                })
            })
            .subscribe()
        return () => { supabase.removeChannel(channel) }
    }, [load])

    const mine = isGuest ? [] : (rooms || []).filter(r => r.host_id === user.id)
    const others = (rooms || [])
        .filter(r => (isGuest || r.host_id !== user.id) && counts[r.id] > 0)
        .sort((a, b) => counts[b.id] - counts[a.id])
    const close = () => setDialog(null)

    const renderRow = (room, own) => {
        const people = counts[room.id] || 0
        const song = room.current_video
        return (
            <li key={room.id} className="room-row">
                <Link to={`/room/${room.id}`}>
                    {song?.thumbnail ? <img className="room-art" src={song.thumbnail} alt="" loading="lazy" /> : <span className="room-art"><Music size={20} /></span>}
                    <span className="track-text">
                        <strong>{room.name}{room.is_private && <Lock size={15} aria-label="Private" />}</strong>
                        <small>{song?.title || 'Nothing played yet'}</small>
                    </span>
                    <span className={`listeners ${people ? 'is-live' : ''}`}>{people ? `${people} listening` : 'Empty'}</span>
                </Link>
                {own && (
                    <>
                        <button className="icon-btn" onClick={() => setDialog({ type: 'edit', room })} aria-label={`Edit ${room.name}`}><Pencil size={18} /></button>
                        <button className="icon-btn" onClick={() => setDialog({ type: 'delete', room })} aria-label={`Delete ${room.name}`}><Trash2 size={18} /></button>
                    </>
                )}
            </li>
        )
    }

    return (
        <>
            <Toasts toasts={toasts} />
            <div className="wrap">
                <header className="site-head">
                    <img src="/logo-dark.svg" alt="SyncYTM" />
                    <span className="spacer" />
                    {isGuest ? <span className="hint">{displayNameOf(user)} (guest)</span> : (
                        <button className="btn btn-quiet" onClick={() => setDialog({ type: 'profile' })} title="Change your username">{displayNameOf(user)} <Pencil size={15} /></button>
                    )}
                    <button className={`btn ${isGuest ? 'btn-primary' : 'btn-quiet'}`} onClick={signOut}>{isGuest ? 'Sign in' : 'Sign out'}</button>
                </header>

                {failed && (
                    <p className="notice row">Couldn’t load the rooms. <button className="btn btn-outline btn-sm" onClick={load}>Try again</button></p>
                )}

                {!isGuest && (
                    <section className="section">
                        <div className="section-head">
                            <h2>Your rooms</h2>
                            <button className="btn btn-primary" onClick={() => setDialog({ type: 'create' })}><Plus size={18} /> Create room</button>
                        </div>
                        <ul className="rooms">
                            {mine.map(r => renderRow(r, true))}
                            {rooms && mine.length === 0 && <li className="boxed-empty">Create a room, then send its link to your friends.</li>}
                        </ul>
                    </section>
                )}

                <section className="section">
                    <div className="section-head"><h2>Rooms playing now</h2></div>
                    <ul className="rooms">
                        {others.map(r => renderRow(r, false))}
                        {rooms && others.length === 0 && (
                            <li className="boxed-empty">{isGuest ? 'No one is listening right now. Sign in to start a room of your own.' : 'No one else is listening right now. Start a room and invite someone.'}</li>
                        )}
                    </ul>
                </section>
            </div>
            <Footer />

            {(dialog?.type === 'create' || dialog?.type === 'edit') && (
                <RoomDialog
                    room={dialog.room} userId={user.id} onClose={close}
                    onSaved={(room, created) => {
                        close()
                        if (created) navigate(`/room/${room.id}`)
                        else { load(); notify('Room saved', 'success') }
                    }}
                />
            )}
            {dialog?.type === 'delete' && (
                <DeleteDialog room={dialog.room} onClose={close} onDeleted={() => {
                    setRooms(prev => prev.filter(r => r.id !== dialog.room.id))
                    close()
                    notify('Room deleted')
                }} />
            )}
            {dialog?.type === 'profile' && <ProfileDialog user={user} onClose={close} onSaved={() => { close(); notify('Username saved', 'success') }} />}
        </>
    )
}

/** Runs a save, tracking progress and showing any problem in the form. */
const useSave = () => {
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const run = async (action) => {
        setBusy(true)
        setError('')
        try {
            const { data, error: failed } = await action()
            if (failed) throw failed
            return { ok: true, data }
        } catch (err) {
            setError(err.message || 'That didn’t save. Try again.')
            return { ok: false }
        } finally {
            setBusy(false)
        }
    }
    return { busy, error, setError, run }
}

function RoomDialog({ room, userId, onClose, onSaved }) {
    const [name, setName] = useState(room?.name || '')
    const [isPrivate, setIsPrivate] = useState(room?.is_private || false)
    const [password, setPassword] = useState('')
    const { busy, error, setError, run } = useSave()
    const keepsPassword = Boolean(room?.is_private)

    const submit = async (e) => {
        e.preventDefault()
        const trimmed = name.trim()
        if (!trimmed) return setError('Give the room a name.')
        if (containsBadWords(trimmed)) return setError('That name isn’t allowed. Choose another one.')

        const values = { name: trimmed, is_private: isPrivate }
        if (!isPrivate) values.password_hash = null
        else if (password) values.password_hash = password

        const { ok, data } = await run(() => (room
            ? supabase.from('rooms').update(values).eq('id', room.id).select(COLUMNS).single()
            : supabase.from('rooms').insert([{ ...values, host_id: userId }]).select(COLUMNS).single()))
        if (ok) onSaved(data, !room)
    }

    return (
        <Modal title={room ? 'Edit room' : 'Create a room'} onClose={onClose}>
            <form onSubmit={submit}>
                <label className="field"><span>Room name</span>
                    <input className="input" autoFocus value={name} onChange={e => setName(e.target.value)} required maxLength={60} />
                </label>
                <label className="check"><input type="checkbox" checked={isPrivate} onChange={e => setIsPrivate(e.target.checked)} /> Ask for a password to enter</label>
                {isPrivate && (
                    <label className="field"><span>Password</span>
                        <input className="input" value={password} onChange={e => setPassword(e.target.value)} required={!keepsPassword} autoComplete="off"
                            placeholder={keepsPassword ? 'Leave empty to keep the current one' : 'Don’t reuse one of your own passwords'} />
                    </label>
                )}
                {error && <p className="error-text" role="alert">{error}</p>}
                <div className="modal-actions">
                    <button type="button" className="btn btn-quiet" onClick={onClose}>Cancel</button>
                    <button className="btn btn-primary" disabled={busy}>{room ? 'Save room' : 'Create room'}</button>
                </div>
            </form>
        </Modal>
    )
}

function DeleteDialog({ room, onClose, onDeleted }) {
    const { busy, error, run } = useSave()
    const remove = async () => {
        const { ok } = await run(() => supabase.from('rooms').delete().eq('id', room.id))
        if (ok) onDeleted()
    }
    return (
        <Modal title={`Delete “${room.name}”?`} onClose={onClose}>
            <p className="hint">Its queue is deleted too, and the link stops working. This can’t be undone.</p>
            {error && <p className="error-text" role="alert">{error}</p>}
            <div className="modal-actions">
                <button className="btn btn-quiet" onClick={onClose}>Keep room</button>
                <button className="btn btn-danger" onClick={remove} disabled={busy}>Delete room</button>
            </div>
        </Modal>
    )
}

function ProfileDialog({ user, onClose, onSaved }) {
    const [username, setUsername] = useState(user.user_metadata?.username || '')
    const { busy, error, run } = useSave()
    const submit = async (e) => {
        e.preventDefault()
        const { ok } = await run(() => supabase.auth.updateUser({ data: { username: username.trim() } }))
        if (ok) onSaved()
    }
    return (
        <Modal title="Change username" onClose={onClose}>
            <form onSubmit={submit}>
                <label className="field"><span>Username</span>
                    <input className="input" autoFocus value={username} onChange={e => setUsername(e.target.value)} required minLength={3} maxLength={32} />
                </label>
                {error && <p className="error-text" role="alert">{error}</p>}
                <div className="modal-actions">
                    <button type="button" className="btn btn-quiet" onClick={onClose}>Cancel</button>
                    <button className="btn btn-primary" disabled={busy}>Save username</button>
                </div>
            </form>
        </Modal>
    )
}
