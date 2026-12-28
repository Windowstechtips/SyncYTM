import React from 'react'
import { Check, X } from 'lucide-react'
import { displayNameOf, identityOf } from '../../sync/host'

/** The same person always gets the same colour. */
export const hueOf = (id = '') => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)

export function Avatar({ id, name }) {
    return <span className="avatar" style={{ '--hue': hueOf(id) }} aria-hidden="true">{(name || '?')[0].toUpperCase()}</span>
}

export default function PeoplePanel({ sync, user, requests, onApprove, onDeny }) {
    const { peers, remotes, isAuthority, ownerAway, isActingHost, actingHost } = sync
    const people = [{ peerId: user.id, userEmail: identityOf(user), username: displayNameOf(user), me: true }, ...peers]

    const roleOf = (p) => {
        if (p.me ? sync.isRoomOwner : p.peerId === sync.ownerId) return 'Host'
        if (ownerAway && p.peerId === actingHost?.peerId) return 'Standing in for the host'
        return remotes.has(p.userEmail) ? 'Can control' : 'Listening'
    }

    return (
        <div className="people">
            {isAuthority && requests.length > 0 && (
                <section className="requests">
                    <h3>Song requests</h3>
                    {requests.map(r => (
                        <div key={r.id} className="request">
                            <img src={r.video.thumbnail} alt="" />
                            <div className="track-text"><strong title={r.video.title}>{r.video.title}</strong><small>from {r.name}</small></div>
                            <button className="icon-btn is-good" onClick={() => onApprove(r)} aria-label={`Add ${r.video.title}`}><Check size={18} /></button>
                            <button className="icon-btn" onClick={() => onDeny(r)} aria-label={`Dismiss ${r.video.title}`}><X size={18} /></button>
                        </div>
                    ))}
                </section>
            )}

            {ownerAway && (
                <p className="notice">
                    {isActingHost ? 'The host is away, so you’re standing in. They’ll take over again when they return.'
                        : `The host is away. ${actingHost?.username || 'Someone'} is standing in.`}
                </p>
            )}

            <ul>
                {people.map(p => {
                    const role = roleOf(p)
                    const fixed = p.me || role === 'Host' || role === 'Standing in for the host'
                    const granted = remotes.has(p.userEmail)
                    return (
                        <li key={p.me ? 'me' : p.peerId} className="person">
                            <Avatar id={p.peerId} name={p.username} />
                            <div className="track-text"><strong>{p.username}{p.me && ' (you)'}</strong><small>{role}</small></div>
                            {isAuthority && !fixed && (
                                <button className={`btn btn-sm ${granted ? 'btn-quiet' : 'btn-outline'}`} onClick={() => sync.setRemote(p.userEmail, !granted)}>
                                    {granted ? 'Remove control' : 'Give control'}
                                </button>
                            )}
                        </li>
                    )
                })}
            </ul>
        </div>
    )
}
