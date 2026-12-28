# SyncYTM sync protocol, version 2

The contract between the web app and the desktop app (SyncYTM-Rust). Both join the same rooms, so a change here
affects both. The web implementation is `src/hooks/useRoomSync.js` (engine), `src/hooks/useRoomChannel.js`
(transport) and `src/sync/` (the maths, unit tested, and the easiest part to port).

**Compatibility rule:** only add optional fields and new message types. Never rename, remove or change the meaning of
an existing one. Receivers ignore types and fields they don't know. Version 1 is what the desktop app speaks today,
and it keeps working.

## Transport

- Supabase Realtime channel `room:<room id>`, broadcast event `message`, `self: false`.
- Presence key is the user id. Presence data:

| Field | Since | Meaning |
| --- | --- | --- |
| `user_email` | 1 | The person's *identity*: email, or user id for guests. Never empty. |
| `username` | 1 | Display name |
| `session` | 2 | Random id for this tab or app instance |
| `joined_at` | 2 | Local ms timestamp of joining |
| `protocol` | 2 | `2`. Absent means version 1 |

Envelope:

```json
{ "sender": "<user id>", "senderEmail": "<identity>", "senderName": "…", "session": "<session id>",
  "target": "<user id, optional>", "data": { "type": "…" } }
```

- With `target`, everyone else ignores the message.
- Drop messages with your own `sender` only if `session` is also yours (or missing). The same person may be connected twice.
- Realtime drops messages over 256 KB. Send at most 250 queue items per message, and the rest as `queue-add-batch`.

## Who is in charge

The **authority** decides the room's time.

1. The owner (`rooms.host_id`) while present. If the owner has several sessions, the newest `joined_at` leads and the others follow.
2. Otherwise a stand-in: members with remote control if there are any, else everyone; lowest user id by plain byte order.
   Version 2 waits 3 s after the owner disappears, so a page refresh doesn't trigger it.

Accept commands only from the owner, the authority, or an identity in the remote list. Accept `sync-state`,
`time-ping`, `grant-remote` and `sync-remotes` only from the owner or authority.
These are courtesy checks: the sender's name and id are not verified by the server.

## Clocks

`hostSentAt`, `hostAt` and `at` are ms on the **authority's** clock. Computers are often seconds apart, so never
compare them with your own clock directly. Estimate the offset first:

```
rtt    = received - sent
offset = hostTime - (sent + received) / 2      host clock minus ours
```

Keep the last 10 samples from the past 3 minutes and use the one with the smallest `rtt`. Samples come from:

- `clock-ping { t0 }` to the authority → `clock-pong { t0, hostAt }` back (version 2). Sent at 0.2, 0.7, 1.3 and 2.5 s after joining, then every 20 s.
- `request-sync { clientSentAt }` → `sync-state { clientSentAt, hostSentAt }` (version 1 hosts).

Only use a `sync-state` as a sample if its `clientSentAt` is one you sent: version 1 hosts answer the whole room.
Discard everything when the authority changes. With no offset yet, treat a message as sent the moment it arrived.

## Messages

Times are in seconds. **Bold** fields are new in version 2 and optional.

### From anyone with control

| `type` | Fields | Notes |
| --- | --- | --- |
| `play` | `time`, **`at`** | Room was at `time` at the moment `at` |
| `pause` | **`time`** | Stop exactly here |
| `seek` | `time`, **`at`** | |
| `play-video` | `video`, **`at`** | New track from 0. See "Track changes" |
| `queue-add` / `queue-add-batch` | `video` / `videos` | Skip rows whose `queueItemId` you already have. The same song may be queued twice |
| `queue-remove-batch` | `itemIds` | `queueItemId`s |
| `queue-clear` | | |
| `infinite-queue-toggle` | `enabled` | |

### From the authority

| `type` | Fields | Notes |
| --- | --- | --- |
| `time-ping` | `time`, `hostSentAt`, **`playing`**, **`videoId`**, **`queueLength`** | Every 4 s, also while paused, and as soon as playback starts or recovers |
| `sync-state` | `state`, `hostSentAt`, `clientSentAt` | `state`: `url`, `currentVideo`, `isPlaying`, `queue`, `infiniteQueue`, `time`. Version 2 sends it with `target` |
| `grant-remote` | `targetEmail`, `value` | `targetEmail` is an identity |
| `sync-remotes` | `remotes` | Full list of identities |
| **`clock-pong`** | `t0`, `hostAt` | |

### From anyone

| `type` | Fields | Notes |
| --- | --- | --- |
| `request-sync` | `clientSentAt` | |
| **`clock-ping`** | `t0` | |
| `request-song` | `video` | |
| `chat` | `payload` | |
| `request-host-handoff` | | Owner only, on connecting |
| `host-handoff` | `state` | Reply from the stand-in. The owner accepts one, within 15 s of connecting |

## Staying in sync

Keep an anchor `{ pos, at }` in **your own** clock. The room is at `pos + (now - at)` while playing. Every ping moves the anchor.

- **Correcting:** `drift = room - player`. Seek at once if it is 2 s or more. Otherwise seek only if four readings in a row,
  500 ms apart, are past 0.2 s in the same direction.
- **Seek cost:** measure the drift left after each seek and add it to the next seek's target.
- **Back off:** from the third correction in 45 s, each one raises the 0.2 s limit by 1.6× (up to 1.5 s) and lengthens the wait.
- **Mismatch:** if a ping's `playing` or `videoId` differs from yours, or `queueLength` differs twice running, send `request-sync`.
- **Lost songs:** remember rows you added until a `sync-state` contains them (or a ping's `queueLength` matches yours). If a `sync-state` of under 250 rows lacks one, send it again with the same `queueItemId`.
- **Silence:** no ping for 13 s, send `request-sync`.
- **Your own commands win briefly:** ignore pings and states the host sent before it could have heard your last command.
- **Track changes:** the host needs a moment to load a new track. Don't correct drift until its first ping, or for 8 s.
- **A stalled authority** reports where the room should be, not where its player is stuck, then catches up.

## Database

Only the owner may write to `rooms`. It saves `progress` and `last_updated_at` on every change and every 20 s while playing.
On loading a playing room, add the time since `last_updated_at` only if that is under 30 s. If it is older nobody was hosting, so continue from `progress`.

## To do in the desktop app

In order of benefit:

1. **Use a clock offset.** `TimePing` and `SyncState` compare `current_epoch_ms()` across machines. A clock 1 s off means a constant 1 s error.
2. **Match `client_sent_at`** to a request you sent before using it.
3. **Answer `clock-ping`** and send the new `time-ping` fields. In serde these are `#[serde(default)] Option<_>`.
4. **Check who sent a command.** `process_sync_data` currently accepts playback and queue changes from anyone.
5. **Compare queue rows by `queue_item_id`**, not video id, or songs queued twice are lost.
6. **Announce** `session`, `joined_at` and `protocol: 2` in presence. Send `at` with commands and `time` with `pause`
   (`Pause` becomes a struct variant with an optional `time`).
