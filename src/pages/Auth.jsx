import React, { useState } from 'react'
import { Link, Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'

export default function Auth() {
    const { user, signIn, signUp, continueAsGuest } = useAuth()
    const from = useLocation().state?.from
    const invited = from?.startsWith('/room/')

    // People following an invite mostly just want in, so offer the quickest way first.
    const [mode, setMode] = useState(invited ? 'guest' : 'signin') // 'signin' | 'signup' | 'guest' | 'confirm'
    const [form, setForm] = useState({ email: '', password: '', username: '', guest: '' })
    const [error, setError] = useState('')
    const [busy, setBusy] = useState(false)

    if (user) return <Navigate to={from || '/dashboard'} replace />

    const set = (key) => (e) => { setForm(f => ({ ...f, [key]: e.target.value })); setError('') }
    const switchTo = (next) => { setMode(next); setError('') }

    const submit = async (e) => {
        e.preventDefault()
        if (mode === 'guest') return continueAsGuest(form.guest)
        setBusy(true)
        try {
            const { data, error: failed } = mode === 'signin'
                ? await signIn(form.email.trim(), form.password)
                : await signUp(form.email.trim(), form.password, form.username.trim())
            if (failed) setError(failed.message)
            // No session after signing up means the email address must be confirmed first.
            else if (mode === 'signup' && !data.session) setMode('confirm')
        } catch {
            setError('Couldn’t reach the server. Check your connection and try again.')
        } finally {
            setBusy(false)
        }
    }

    if (mode === 'confirm') {
        return (
            <main className="center-page">
                <div className="auth">
                    <h1>Check your email</h1>
                    <p>We sent a link to {form.email}. Open it to finish creating your account, then sign in.</p>
                    <button className="btn btn-primary" onClick={() => switchTo('signin')}>Back to sign in</button>
                </div>
            </main>
        )
    }

    const title = { signin: 'Sign in', signup: 'Create an account', guest: invited ? 'You’re invited to listen' : 'Join as a guest' }[mode]
    return (
        <main className="center-page">
            <div className="auth">
                <Link to="/"><img src="/logo-dark.svg" alt="SyncYTM home" /></Link>
                <h1>{title}</h1>
                <form onSubmit={submit}>
                    {mode === 'guest' ? (
                        <label className="field"><span>Your name</span>
                            <input className="input" value={form.guest} onChange={set('guest')} required pattern=".*\S.*" maxLength={32} autoFocus autoComplete="nickname" />
                        </label>
                    ) : (
                        <>
                            {mode === 'signup' && (
                                <label className="field"><span>Username</span>
                                    <input className="input" value={form.username} onChange={set('username')} required minLength={3} maxLength={32} autoComplete="username" />
                                </label>
                            )}
                            <label className="field"><span>Email</span>
                                <input className="input" type="email" value={form.email} onChange={set('email')} required autoComplete="email" />
                            </label>
                            <label className="field"><span>Password</span>
                                <input className="input" type="password" value={form.password} onChange={set('password')} required minLength={mode === 'signup' ? 6 : undefined}
                                    autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} />
                            </label>
                        </>
                    )}
                    {error && <p className="error-text" role="alert">{error}</p>}
                    <button className="btn btn-primary" disabled={busy}>
                        {busy ? 'One moment…' : mode === 'guest' ? (invited ? 'Join the room' : 'Join as a guest') : title}
                    </button>
                </form>

                <div className="or">or</div>
                {mode !== 'guest' && <button className="btn btn-outline" onClick={() => switchTo('guest')}>Join as a guest</button>}
                {mode !== 'signin' && <button className="btn btn-outline" onClick={() => switchTo('signin')}>Sign in</button>}
                {mode !== 'signup' && <button className="btn btn-quiet" onClick={() => switchTo('signup')}>Create an account</button>}
                {mode === 'guest' && <p className="hint">Guests can join any room. You need an account to make your own.</p>}
            </div>
        </main>
    )
}
