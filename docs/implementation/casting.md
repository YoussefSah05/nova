# Casting — research and proposed slices

Status: research done 2026-11-16; slices proposed, not started. Plan context:
[`frontend-plan-2026-11.md`](frontend-plan-2026-11.md) item 2. The stance there holds: **send the
stream to the receiver**, which decodes the original; macOS screen mirroring is only a fallback
Nova can point to.

## What exists

- **AirPlay** (`src-tauri/src/airplay.rs`, `useAirPlay.ts`): a second, AVFoundation engine takes
  over while an AirPlay route is picked. `AVRoutePickerView` sits over the top-right device slot
  (redesign R2). The Apple TV pulls the proxy URL through AVFoundation.
- **HLS proxy** (`crates/hls-proxy`):
  - Every route is scoped to a session token, and nothing a session's manifests didn't name is
    fetched.
  - Responses carry `Access-Control-Allow-Origin: *`.
  - It binds **127.0.0.1 only**.
- **Remux** (`crates/media/src/remux.rs`): ffmpeg writes fragmented-MP4 HLS. Video is copied, or
  transcoded to H.264 on the `TranscodeHls` route; audio is always stereo AAC 192 kbit/s.
- **Caption routes** `/captions/{token}/…` exist as stubs.

## References

| Source | Findings |
| --- | --- |
| [Cast supported media](https://developers.google.com/cast/docs/media) | Containers include MP2T and MP4; HLS is supported. Video depends on the device: older Chromecasts take H.264 High up to 4.1 or 4.2 only; Chromecast with Google TV adds HEVC and VP9; Google TV Streamer adds AV1. "HEVC is not supported on Transport Stream containers." Audio: AAC, MP3, Opus and others; AC-3 and E-AC-3 only as passthrough. Captions: WebVTT, TTML, CEA-608/708. **"With adaptive bitrate streaming protocols, you must implement CORS"**, and subtitle files need CORS too. |
| Cast reference: [`MediaInformation`](https://developers.google.com/cast/docs/reference/caf_receiver/cast.framework.messages.MediaInformation), [`chrome.cast.media`](https://developers.google.com/cast/docs/reference/web_sender/chrome.cast.media) | The Default Media Receiver's app ID is `CC1AD845`. HLS segment formats are given in the LOAD message (`hlsSegmentFormat`, e.g. `fmp4`/`ts_aac`; `hlsVideoSegmentFormat` `fmp4`/`mpeg2_ts`); there is a `LIVE` stream type. |
| [Cast sender design checklist](https://developers.google.com/cast/docs/design_checklist/sender), [Cast button](https://developers.google.com/cast/docs/design_checklist/cast-button) | The cast button sits top right and shows four states. While casting, the sender offers an expanded controller and a mini controller, leaving the content screen doesn't stop the cast, and there is an easy way back to the controls. |
| [Apple TN3179: local network privacy](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy) | Introduced on macOS 15. **Outgoing TCP to a LAN address, UDP multicast and all Bonjour browsing need permission; listening for and accepting incoming TCP doesn't.** The app needs `NSLocalNetworkUsageDescription` and `NSBonjourServices` (for each browsed type). Permission is tracked by code signature: unsigned or ad-hoc builds may not keep it reliably. AirPlay itself is exempt. |
| VLC's Chromecast output (developer list and commits, [design](https://mailman.videolan.org/pipermail/vlc-devel/2015-October/104805.html), ["don't transcode supported codecs"](https://mailman.videolan.org/pipermail/vlc-commits/2017-February/039669.html)) | Community and developer material, not documentation. VLC serves the stream itself over HTTP (live Matroska at first; an HLS pipeline later), and it remuxes when the receiver can decode, transcoding to H.264 otherwise. Users report quality problems when transcoding. |
| DLNA/UPnP TVs (forum reports: [Jellyfin](https://forum.jellyfin.org/t-solved-getting-dlna-to-work-on-samsung-8-series-tv), [MythTV](https://lists.mythtv.org/pipermail/mythtv-users/2019-September/401352.html); [Samsung specs](https://developer.samsung.com/smarttv/develop/overview.html)) | HLS through a DLNA renderer is inconsistent, especially on LG; progressive MPEG-TS or MP4 over HTTP is the safer format. Each TV advertises what it accepts (`protocolInfo`), and real hardware has to be tested. |
| Phone browsers (secondary sources; conflicting on Android) | iOS Safari plays HLS natively, and iOS 17.1+ also has Managed Media Source for hls.js. Android Chrome's native HLS is reported both ways, so detect: native when `canPlayType("application/vnd.apple.mpegurl")`, else hls.js with MSE. |
| Rust Cast senders: [`rust_cast`](https://lib.rs/crates/rust_cast), [`cast-sender`](https://docs.rs/crate/cast-sender/0.3.0), `oxicast` | The CASTV2 protocol: TLS to port 8009 (devices use self-signed certificates), length-prefixed protobuf `CastMessage` frames with JSON payloads on namespaces (connection, heartbeat, receiver, media). `rust_cast` runs `protoc` at build time. The message is small enough to declare with `prost` derives: **pure Rust, no C++ protobuf beside ONNX Runtime.** |

Not observed: Plex's and YouTube's desktop senders (signed-in apps), and any real receiver yet.

## Findings for Nova

1. **Delivery mostly exists.** The proxy already makes fMP4 HLS with H.264 or copied video and
   AAC audio, with CORS. That is what the Default Media Receiver and phone browsers play. The
   missing piece is a **LAN listener** that serves only what was handed to a cast.
2. **Receiver capability decides remux or transcode.** Copied HEVC works on Google TV but not on
   older Chromecasts, and AC-3 audio is already transcoded. The first version asks the device's
   model and picks H.264 transcoding for HEVC sources on H.264-only receivers.
3. **Permissions.** Cast discovery (`_googlecast._tcp`) and DLNA's SSDP multicast need the Local
   Network permission. Serving the stream to the TV doesn't. `Info.plist` needs
   `_googlecast._tcp` added. Nova isn't signed yet (M30), so the permission may not persist in dev
   builds; that is a known limit until signing.
4. **One upstream connection.** The receiver pulls through Nova, so a provider that allows one
   connection sees one. The Mac stops its own playback while casting, as AirPlay does now.

## Proposed slices (each with its own contract, tests and review)

1. **C1 — LAN cast delivery** (backend):
   - a second proxy listener on the LAN address, open only while a cast is active;
   - fresh unguessable per-cast tokens that map to one existing session;
   - no provider URLs or credentials reach the receiver, and nothing else is served;
   - captions as WebVTT through the caption routes;
   - `Info.plist` entries.
   Tested with a local HTTP client on the LAN address.
2. **C2 — Google Cast sender** (backend + frontend):
   - discovery with mDNS;
   - a CASTV2 client (TLS, `prost` messages, heartbeat);
   - Default Media Receiver LOAD with the cast URL, a live or buffered stream type, and caption
     tracks;
   - play, pause, seek, volume and stop, with status events.
   In the player:
   - a Cast button beside AirPlay in the device slot, with the four checklist states;
   - a device list;
   - a "Playing on …" screen whose controls drive the TV, extending the AirPlay overlay;
   - resume progress written as for local playback;
   - channel switching that re-loads the receiver.
3. **C3 — Phone receiver page:**
   - Nova serves a small player page on the LAN listener and shows a QR code;
   - the phone plays the cast URL (native HLS, else hls.js);
   - the page offers play/pause only, and Nova remains the controller.
4. **C4 — DLNA/UPnP TVs:**
   - SSDP discovery and the device description;
   - AVTransport `SetAVTransportURI`/`Play`/`Pause`/`Seek`/`Stop`, with position polling;
   - progressive MPEG-TS or MP4 according to the TV's `protocolInfo`;
   - no captions in the first version.

AirPlay improvements (captions, channel switching while engaged) follow C2, reusing its remote
state.

## Quality targets (to measure on real receivers, not assumed)

- Startup to the first frame on the receiver.
- End-to-end delay on live channels.
- Rebuffering on a home network.
- Source resolution and frame rate kept when remuxing.

## Decisions (2026-11-16)

- Order after C1: Google Cast (C2), phone page (C3), DLNA TVs (C4).
- The user has a Chromecast or Google TV, an Apple TV or AirPlay TV, a DLNA smart TV, and phones
  for on-device checks.

## C1 contract — LAN cast delivery

- **Cast links.** `ProxyHandle::open_cast(session_token, receiver)` returns a link for one
  existing playback session:
  - a fresh unguessable cast token (random UUID);
  - a URL on the Mac's LAN address: `master.m3u8` for HLS and remux sessions, `file` for direct
    files.
  `close_cast(cast_token)` drops it.
- **A second listener.** It binds the address of the interface that reaches the receiver (found
  by connecting a UDP socket, which sends nothing). It opens with the first link and closes with
  the last, and while a link is open it can't move to another interface. It never binds
  `0.0.0.0`.
- **Same routes, a different scope.**
  - The cast listener serves `/stream/{cast_token}/…` (master, resource, file, local) with the
    existing handlers.
  - Tokens resolve through the cast links only: a local playback token returns 404 there, and a
    cast token returns 404 on the local listener.
  - Rewritten manifests name the LAN origin and the cast token.
  - `/health` and the caption stubs aren't served.
- **Only the receiver.** Each link accepts requests only from the receiver's address; any other
  device gets 403.
- **Unchanged guarantees:** opaque URLs only, no provider URLs or credentials in any response,
  nothing fetched that the session's manifests didn't name, and the same upstream safety rules
  (no local upstreams). A released session makes its links answer 404.
- **macOS:** `Info.plist` adds `_googlecast._tcp` to `NSBonjourServices`. The usage text now
  names casting as well as AirPlay. Accepting the receiver's connections needs no permission
  (TN3179).
- **Tests:**
  - a cast link serves the master, its variant and its segments, rewritten to the cast origin
    and token, with no credentials;
  - local tokens are refused on the cast listener and cast tokens on the local one;
  - a peer other than the receiver gets 403;
  - closing the last link closes the listener;
  - a second interface is refused while a link is open;
  - an unknown session is refused.
- **Non-goals:**
  - Tauri commands and any UI (C2);
  - captions over the cast listener (C2, with the WebVTT routes);
  - receiver capability and transcoding choice (C2).

## C1 results — 2026-11-16

- `crates/hls-proxy/src/cast.rs`:
  - **Cast links:** `ProxyHandle::open_cast`, `close_cast`, `close_casts_of` (call it when a
    session is released) and `close_all_casts`.
  - **Routing:** the routes resolve tokens through a scope, local or cast.
  - **Receiver check:** a route layer on the cast listener allows only the receiver's address
    (IPv4-mapped addresses compare equal).
  - **Local address:** the listener binds the address that a connected UDP socket picks for the
    receiver.
- **Closing a link ends what it is still streaming.** A direct file or a live stream stops at
  once, together with its upstream request, instead of when the receiver hangs up.
- Links whose session was released are dropped whenever links change, and the listener closes
  with the last one.
- Refused receivers: unspecified, multicast, broadcast and link-local IPv6 addresses (a URL can't
  carry the zone). A local address that can't serve is its own error.
- `Info.plist`: `_googlecast._tcp` and new usage text.
- Tests: 10 new, 29 in the crate.
  - Covered: a cast link serves the master, variant and segments with the cast origin and token
    and no credentials; tokens work only on their own listener; health and captions aren't
    served; another peer gets 403; the listener closes with the last link; one interface at a
    time; unknown sessions and bad receivers are refused; a released session answers 404 and
    its links are dropped; direct files use the file URL; an endless response stops when its
    link closes; `close_all_casts`.
- **Not covered:**
  - a remux session over the cast listener: it needs ffmpeg and a real stream, and its segments
    are relative `local/` paths that resolve under the cast token;
  - a real receiver, which comes in C2.
- **Independent review:** no high-severity issues. Two confirmed issues, both fixed: streams
  outlived their link, and released sessions kept their links. Two of the low issues were also
  fixed: link-local IPv6 receivers are refused, and a bad local address has its own error. Test
  gaps were filled where possible without ffmpeg.

## C2 split

C2 is too large for one review, so it has two parts:
- **C2a:** the `nova-cast` crate, covering discovery and the Cast protocol client;
- **C2b:** Tauri commands and the player UI.

Protocol references:
- [node-castv2](https://github.com/thibauts/node-castv2), a community description of the
  protocol;
- Google's receiver reference for
  [messages](https://developers.google.com/cast/docs/reference/web_receiver/cast.framework.messages),
  [`LoadRequestData`](https://developers.google.com/cast/docs/reference/web_receiver/cast.framework.messages.LoadRequestData)
  and [`Track`](https://developers.google.com/cast/docs/reference/web_receiver/cast.framework.messages.Track).

What they establish:
- **Transport:** TLS to port 8009. Each frame is a 4-byte big-endian length followed by a
  protobuf `CastMessage` (fields 1–7) carrying a JSON payload.
- **Addressing:** the sender is `sender-0` and the device is `receiver-0`.
- **Session setup:** CONNECT on the connection namespace, then PING/PONG on the heartbeat
  namespace about every 5 s (a silent sender is dropped). LAUNCH on the receiver namespace
  answers with RECEIVER_STATUS, which carries the app's `transportId`. The sender then sends a
  CONNECT to that id, followed by media messages.
- **Media:** LOAD, PLAY, PAUSE, SEEK, STOP and GET_STATUS go on the media namespace with
  `mediaSessionId`, and replies are MEDIA_STATUS. Errors are `LOAD_FAILED`, `LOAD_CANCELLED`,
  `INVALID_REQUEST` and `INVALID_PLAYER_STATE`.
- **Values:** player states are IDLE, PLAYING, PAUSED and BUFFERING; idle reasons are CANCELLED,
  INTERRUPTED, FINISHED and ERROR; stream types are BUFFERED and LIVE.
- **Text tracks:** a track is `{trackId, type: TEXT, trackContentId, trackContentType: text/vtt,
  subtype: SUBTITLES, name, language}`.

Not established from documentation:
- the casing of the segment-format value on the wire. The sender SDK uses lowercase (`fmp4`),
  and one community report shows `ts_aac` working; this has to be checked on the Chromecast;
- the device's TXT `ca` capability bits. Community sources say bit 0 means video output; this
  has to be checked on the devices.

## C2a contract — Cast protocol crate (`crates/cast`)

- **Protocol layer:**
  - `CastMessage` is declared with `prost` derives (pure Rust, nothing compiled at build time);
  - frames are length-prefixed, and anything over 64 KiB is refused;
  - typed JSON payloads cover receiver and media messages.
- **Client:**
  - `CastClient::connect(ip, port)` opens TLS (devices use self-signed certificates, so none is
    checked; the crate states this). `CastClient::over(stream)` runs the same client on any
    stream, which is what the tests use;
  - a reader task and a writer task; requests are matched to replies by `requestId`, with a
    timeout;
  - heartbeat: a PING every 5 s and a PONG to the receiver's PING. The connection counts as
    closed after 15 s of silence;
  - other status updates are broadcast as events: media status, receiver status, and closed with
    a reason.
- **Calls:**
  - launch the Default Media Receiver (`CC1AD845`) and connect to its transport;
  - `load(LoadRequest)`: URL, content type, live or buffered, title, image, start position,
    segment format and WebVTT tracks;
  - play, pause, seek, stop, volume and mute; stop the app.
  Load errors come back as typed errors.
- **Discovery:**
  - `_googlecast._tcp` over mDNS gives devices found and devices lost;
  - each device has an id, a friendly name, a model, an address and a port;
  - devices without video output are left out where `ca` says so.
  - A model table answers "can it decode HEVC?" as yes, no or unknown. C2b transcodes when the
    answer isn't yes.
- **Tests:**
  - a frame round trip and the oversize refusal;
  - against a fake receiver on an in-memory stream: launch, connect to the transport, the LOAD
    payload (stream type, tracks, start position), play and pause, a load failure as a typed
    error, the PING/PONG answer, the closed event after silence, request timeout and the TXT
    parsing.
- **Non-goals:**
  - device authentication (optional for senders);
  - queues, and receiver apps other than the Default Media Receiver;
  - a TLS test against a real device (that is C2b's on-device check).

## C2a results — 2026-11-16

- **`crates/cast` (`nova-cast`):**
  - `proto` is `CastMessage` declared with `prost` derives, plus framing;
  - `messages` holds the receiver and media payloads and builds LOAD;
  - `client` is `CastClient` (TLS, heartbeat, request/reply, events, `disconnect`);
  - `discovery` is mDNS, and `capability` holds the HEVC model table.
- **Dependencies:** `prost` 0.14 and `mdns-sd` 0.21 are new. `rustls`/`tokio-rustls` use the
  `ring` provider already in the build. Nothing is compiled at build time (no `protoc`, no C++
  protobuf).
- **Protocol handling:**
  - Replies are matched only when they are addressed to `sender-0`, since a broadcast can carry
    another sender's request id.
  - A receiver status ends Nova's app session only when it lists applications without it.
  - A dropped request removes its waiter.
  - Closing stops the reader and writer, flushes a goodbye CLOSE, and drops the stream.
  - PONG replies are queued without waiting, and writes time out, so a stuck write can't block
    the silence check.
- **Discovery:**
  - The device address is the lowest IPv4 address that isn't link-local, otherwise a routable
    IPv6 address.
  - A device can be reported found again, so callers keep devices by id.
- **Tests:** 22, plus one opt-in test that lists the Cast devices on the current network
  (`cargo test -p nova-cast -- --ignored --nocapture`). They pass five runs in a row.
- **Not checked yet:**
  - TLS against a real device. The review noted that some device certificates or older firmware
    might fail to parse or negotiate; this is the first thing to try in C2b;
  - the `ca` capability bits and the `fmp4` segment format, on your devices.
  The opt-in discovery test couldn't run here because this machine's tool sandbox blocks Bonjour
  (macOS's own `dns-sd` saw nothing either).
- **Independent review:** five confirmed issues, all fixed with tests:
  - a status that failed to parse ended the session;
  - a dropped request left its waiter behind;
  - a closed connection stayed half-open;
  - a stuck write could stall the silence check;
  - discovery picked an arbitrary address.
  Also done: replies are matched only to this sender, the app is recorded before connecting to
  it, empty languages and unknown active tracks are left out, and invalid volumes are refused.

## C2b contract — Cast in the app

**Backend** (`src-tauri/src/cast_session.rs`, `commands/cast.rs`):
- The app keeps the proxy handle in its state (it used to be leaked), so commands can open cast
  links.
- **Discovery:** `cast_discovery(active)` starts or stops browsing, and `cast:devices` sends the
  device list (id, name, model) whenever it changes. `cast_devices` returns the current list.
- **`cast_engage(profile, media, device, position, title, subtitle)`:**
  - resolve the stream and register a proxy session;
  - an HEVC source on a device not known to decode HEVC is registered again as an H.264
    transcode;
  - open a cast link for the device's address, connect, launch the Default Media Receiver, and
    LOAD (`fmp4` for Nova's remux and transcode; live or buffered; start position for buffered
    media). A negative position means "the saved resume position";
  - any failure undoes every step and returns a readable error;
  - only one cast at a time; a new engage replaces the old one;
  - the cast is owned by the page epoch like AirPlay, so a reload or quit releases it.
- **`cast:status`:** device name, whether it's connected, state (loading, playing, paused,
  buffering, idle), position, duration, volume, mute, finished, and an error.
  - The position is refreshed every second while connected.
  - Losing the device or the app ending reports not connected, with the reason.
- **Progress:** watch progress is written about every 10 s while a buffered title plays on the
  TV, and as completed when the receiver reports it finished. It goes through the same
  repository as local playback.
- **Controls:** `cast_toggle_pause`, `cast_seek_absolute`, `cast_set_volume`, `cast_set_mute`,
  `cast_status`.
- **`cast_disengage(token)`:** quit the receiver app (bounded wait), disconnect, close the cast
  links, and release the session.

**Player** (`useCast`, `Cast.tsx`):
- **Button:** a Cast button in the top bar beside AirPlay. It shows idle, connecting and
  connected.
  - It is always visible. Discovery starts on its first click, so macOS's local-network prompt
    appears in context (Apple's guidance) instead of on every first player open. Google's
    checklist shows the button only when devices exist; that can't be known before discovery
    runs, so this departs from it on purpose.
- **Device list:**
  - names and models, and a searching state;
  - after 8 s with nothing found, a hint about Wi-Fi and the Local Network setting;
  - when connected, "Playing on …" and "Stop casting".
- **Hand-off as with AirPlay:**
  - local playback pauses once the TV plays;
  - stopping or losing the TV resumes locally at the TV's position;
  - the player shows a "Playing on {device}" screen with play/pause, ±10 s and progress. The
    AirPlay screen and this one become one remote-playback screen.
- **Changing media while casting** (next episode, another channel) loads the new item on the
  same TV.
- **AirPlay and Cast exclude each other:** each button is hidden while the other is connected.
- **Tests:** the hook's hand-off (engage → pause local, stop or lost → resume at the TV
  position, media change → re-engage), the device list states, and the backend's choice of
  route and LOAD for HLS, remux and file sessions.
- **Non-goals for C2b:**
  - captions on the TV (a follow-up: serve the live caption cues as WebVTT from the proxy);
  - a volume slider (the TV remote works);
  - keyboard shortcuts driving the TV.

## C2b results — 2026-11-16

- **Backend:**
  - `cast_session.rs` holds discovery, the cast that is playing, the status relay, the
    once-a-second position poll, and the progress writer;
  - `commands/cast.rs` holds `cast_discovery`, `cast_devices`, `cast_engage`, `cast_disengage`,
    the controls and `cast_status`;
  - the proxy handle now lives in the app state, and a page reload or quit releases the cast and
    stops discovery.
- **HEVC:**
  - the proxy's quick probe often can't name the codec for common provider URLs, so the player
    passes what local playback decoded (`sourceVideoCodec`);
  - an HEVC source goes to the TV as an H.264 transcode unless the model is known to decode
    HEVC.
- **Progress:**
  - written every 10 s while a buffered title plays on the TV;
  - the end of the cast is written straight away, by the relay when the TV ends it or by `end`
    when Nova stops it. "Finished" is recorded as completed at its full duration.
  - Idle statuses keep the last known position.
- **Player:**
  - the Cast button with its device list (`Cast.tsx`) and `useCast`;
  - one screen for remote playback (`RemotePlayback.tsx`) shared with AirPlay;
  - local playback pauses as soon as connecting starts, and resumes where it was if the TV can't
    play the title. After the TV finishes, local playback goes to the end, paused;
  - errors stay next to the button for 8 s;
  - a new title while casting goes to the same TV from its saved position.
- **AirPlay:**
  - same screen and the same local pause and resume helpers;
  - live channels no longer seek local playback to the AirPlay time when it ends.
- **Tests:**
  - frontend: 430, of which 11 are new (hand-off, finished, failure, an end reported while
    connecting, media change, late connect after close, discovery lifetime, menu states, error
    notice);
  - backend: the status mapping, the HEVC rule and the LOAD for HLS, remux, live and file
    sessions;
  - typecheck, lint, the production build, clippy and the Rust tests all pass.
- **Independent review:**
  - Four confirmed issues, all fixed:
    - completed progress was never written;
    - after the TV finished, local playback resumed at the start of the cast;
    - errors weren't visible;
    - the HEVC rule didn't fire.
  - Also fixed:
    - `cast_disengage` ends only the cast its token names, and the late stop is queued with
      the other cast commands;
    - ending a cast stops the relay before closing, so the close isn't reported as a lost
      connection;
    - an end reported while connecting hands back;
    - "where local playback was" survives a re-connect;
    - `Media(None)` ends the cast;
    - a reload stops discovery and closes cast links.
- **Not checked yet: the whole flow on a real Chromecast.** It needs the app on your Mac, with
  the TV on the same network.
  - First checks: TLS with the device, the LOAD with `fmp4` for remux, live delay, and resuming
    a film at a saved position. Seeking into a remux that is still being written may not work
    at once.
  - Then: an HEVC channel on an older Chromecast.
- **Known limits (recorded):**
  - captions on the TV (follow-up);
  - player shortcuts still drive local playback under the remote screen, as with AirPlay;
  - stopping a cast during a page reload waits up to 3 s for the TV.

## AirPlay on the LAN route — 2026-11-16

- **Problem found on a device:** AirPlay connected to the Apple TV, but nothing played and the Mac
  stuttered.
  - **Why nothing played:** AirPlay handed the TV a `127.0.0.1` URL. With AirPlay video the TV
    fetches the stream itself, and to the TV that address means itself.
  - **Why the Mac stuttered:** while AirPlay connected, mpv kept playing and AVFoundation loaded
    the same title muted beside it. That meant two decoders and two connections to the provider.
- **AirPlay now uses the cast listener:**
  - `airplay_engage` hands the TV a cast link on the LAN listener.
  - macOS doesn't say which Apple TV was picked, so the link belongs to the first device other
    than this Mac that opens it (`ProxyHandle::open_cast_first_peer`). The Mac's own reads don't
    count, and any other device gets 403. Claims and refusals are logged.
  - The link is served from the interface multicast DNS uses.
- **Hand-off now works like Cast:**
  - the Mac pauses as soon as AirPlay starts loading, and resumes where it was if no TV takes
    the title within 6 s;
  - a new title while on AirPlay goes to the same Apple TV, from its saved position, or from the
    live edge for a channel. `airplay_engage` releases the title it replaces;
  - `airplay_disengage` with a token ends only that title, so a late stop doesn't clear the next
    one.
- **Removed:** the loopback AirPlay URL and the unused `airplay_status` and `airplay_set_volume`
  commands, with their engine code.
- **Tests:** proxy 32 (3 new, for who may use a link), frontend 432 (2 new: pause first, keep the
  TV across titles), desktop 257.
- **Not verified on a device yet:** that the Apple TV plays from the LAN link, and that the Mac
  no longer stutters.
- **Still open:** watch progress isn't written during AirPlay (Cast writes it), and AirPlay
  errors aren't shown.

## AirPlay button — 2026-11-16

- **Problem:** the AirPlay icon showed twice and showed through other menus.
  - Apple's native picker button (`AVRoutePickerView`) was laid over Nova's HTML icon, and the
    two never lined up exactly.
  - A native view always draws above the web page, so the native button floated over any panel
    that opened on top of it.
- **What Apple's documentation says** ([AVRoutePickerView]):
  - it is the only supported AirPlay picker;
  - it has no method to open its list from code;
  - on macOS it offers per-state button colours, a border flag and a delegate that reports when
    the list opens and closes.
- **Fix:**
  - the player's AirPlay button is a normal button, styled like the Cast button, and it turns
    amber while AirPlay plays;
  - clicking it places the native picker over the button with `alphaValue` 0 and calls
    `performClick:` on the picker's inner `NSButton`. The list anchors to the button;
  - when the list closes, the delegate hides the picker again;
  - the native view is never on screen otherwise, so the icon shows once and doesn't leak into
    menus;
  - this replaces the old per-layout repositioning: `airplay_set_picker_rect`, the
    `layoutKey`/`controlsVisible` inputs and their effect are gone.
- **The undocumented part:** the inner `NSButton` is not public API.
  - If AppKit changes and no button is found, the picker stays visible over the button for 8 s,
    so the user can click it directly (`airplay:picker-unavailable`);
  - the warning log records the view tree when that happens.
- **On the device:** the Apple TV claimed its LAN link 5 s after AirPlay started
  (`cast link claimed by its receiver`), so the TV now fetches the stream from the Mac.

[AVRoutePickerView]: https://developer.apple.com/documentation/avkit/avroutepickerview

## AirPlay hand-off timing — 2026-11-16

- **Problem found on a device:** the TV switched to AirPlay, but the film never played.
- **Why:**
  - Nova handed back to the Mac if `externalPlaybackActive` hadn't come within 6 s of the picker
    closing.
  - The Mac's AVPlayer reads the start of the title first (byte-range requests from the Mac's own
    address), and the Apple TV takes over afterwards.
  - On the Apple TV this took 6.04 s and 6.2 s. The timer won, so the link closed 2 ms after the
    TV started streaming.
  - Apple's documentation doesn't describe this hand-off; the timings come from the logs.
- **Fix:**
  - The engine reports `playingLocally`: the item is ready and playing, but not on an external
    route. That only happens when no device took the title (the picker was dismissed or the Mac
    picked), so two polls of it in a row (about 1.6 s) hand back to the Mac.
  - The timeout is now a 20 s backstop.
  - An AirPlay failure is shown next to the button with AVFoundation's own reason (the item
    error, its failure reason and code), and the Mac plays again. Before, the TV sat on an empty
    AirPlay screen.
- **Diagnostics kept:**
  - The engine logs each change of the route, playback state, wait reason, item status, error
    and the last error-log entry, with URLs redacted.
  - The cast listener logs every request: the peer, what was asked (`master.m3u8`, `r/<id>`,
    `file`) and the status, never the token.
- **On the device, after the fix:**
  - The Apple TV claimed the link 6.2 s in, and the engine reported `external=true`.
  - The TV fetched the film three times (206) over 36 s, until playback was stopped.
- **Tests:** frontend 434 (3 new: a slow TV takeover is kept, a dismissed picker hands back,
  failures are shown), desktop 257, proxy 32.

## Controlling the TV — 2026-11-16

- **Problems found on a device:**
  - clicks on the AirPlay screen played or paused the Mac's player underneath, which kept
    playing behind the screen;
  - the Apple TV remote did nothing.
- **Clicks:**
  - The remote-playback screen (AirPlay and Cast) is inside the video region, and its buttons
    weren't marked as controls. Every press bubbled to the surface's tap and double-tap handler,
    which toggled, seeked or went fullscreen on the paused local player.
  - The screen now carries `data-controls`, which the surface and wheel handlers skip.
  - While a TV plays, Space/K and the arrow, J/L and number keys drive the TV. With nothing on a
    TV yet (connecting), they do nothing, and frame stepping is off.
- **TV remote:**
  - Apple's guidance (WWDC23 "Add SharePlay to your app"; `MPRemoteCommandCenter`): the app
    publishes Now Playing and handles remote commands.
  - Nova did neither, and libmpv doesn't register remote commands (checked: no
    MediaPlayer symbols in the Homebrew build).
  - `airplay_remote.rs` registers play, pause, toggle, ±10 s skip and position commands while
    AirPlay plays, and publishes the title, position, duration and rate to
    `MPNowPlayingInfoCenter`. The handlers are removed when AirPlay ends.
  - MediaPlayer is called through the Objective-C runtime, with the framework linked for its key
    constants.
  - Developer forum reports (not Apple statements) say these commands can be unreliable during
    AirPlay. A pause made on the TV still shows on the Mac, because the screen follows
    AVPlayer's rate.
- **Hand-off:**
  - The 14:33 try showed the Mac's muted player playing about 5 s in, just before the TV takes
    over, so two polls of `playingLocally` handed back too early.
  - Picking a device now shows "Connecting to the TV…" with Cancel.
  - It hands back only after about 10 s of playing on the Mac, with a 30 s backstop.
- **Slow start (about a minute, reported):** not diagnosed yet.
  - Each cast request now logs its byte range and the time until the response started (mostly
    the provider's answer), so the next run shows whether the minute is spent upstream.
- **Not verified on a device yet:** the remote commands, the Connecting screen, and the click
  and keyboard fixes in the real app.

### Faster AirPlay connect and the TV remote screen (2026-11-16)

- **Reported:** connecting was slow, the TV couldn't be controlled from Nova, and the screen
  after connecting was a placeholder (icon, title, three buttons, a display-only bar).
- **Connect:**
  - Clicking the AirPlay button now opens the device list and, at the same time, loads the title
    in the AirPlay player paused and muted (`airplay_engage` with `autoplay: false`). Local
    playback keeps running.
  - When AVFoundation reports the external route, local playback pauses, the AirPlay player
    jumps to the local position, unmutes and plays (`airplay_play`).
  - If no route appears 2.5 s after the list closes, the prepared item is started muted (some
    routes need a playing item). If it then plays on the Mac for about 4 s, or no TV takes it in
    20 s, it's released quietly. Local playback was never interrupted, so there is nothing to
    hand back.
  - Status polls are every 0.4 s (were 0.8 s) and report `buffering`.
  - Measured on an Apple TV: button 15:00:39.87, route 42.70 (the user picking), TV fetching
    the film 46.08, about 3.4 s after the pick (was 6 s or more).
- **Control:**
  - The pause and play at 15:01:04 came from the TV side: no on-screen command was logged and no
    `MPRemoteCommandCenter` handler fired. The Apple TV drives the AVPlayer directly, and the
    screen follows its rate.
  - On-screen play/pause and seek now log (`airplay: toggle pause (player)`, `airplay: seek
    (player)`), so a failing control shows in the log.
- **Screen (`RemotePlayback.tsx`, shared by AirPlay and Cast):**
  - blurred poster backdrop, poster, device chip, display-font title and subtitle, and a state
    line for connecting, loading, buffering, playing, paused and live;
  - a glass control bar: a draggable seek bar (seeks on release and holds the target until the
    TV reports it), elapsed and remaining time, ±10 s, play/pause, next episode, TV volume and
    mute, and Stop (Cancel while connecting);
  - controls that can't act yet are disabled; every button has hover, focus-visible and
    keyboard paths.
  - Cast gained `setVolume`/`toggleMute` (`cast_set_volume`, `cast_set_mute`); AirPlay uses
    `airplay_set_volume`.
- **Not verified on a device yet:** AirPlay volume reaching the TV (AVPlayer volume during
  external playback), the redesigned screen in the real app, and Cast volume.

### Responsive TV controls (2026-11-16)

- **Reported:** the remote screen's controls still lagged.
- **Causes found in the code:**
  - the AirPlay status tick ran on the main thread (which also delivers the page's input) every
    0.4 s, and each tick republished Now Playing (a call to another process) and built a full
    diagnosis, including the item's error log;
  - each status report re-rendered the whole player (about 2,000 lines) to move one bar;
  - presses showed nothing until the TV's change came back on the next tick;
  - play/pause was a toggle read from `timeControlStatus`, which can lag during external
    playback (developer forum reports), so a press could go the wrong way; Cast's toggle read
    the last status the same way;
  - the glass control bar's live `backdrop-filter` was recomputed on every time update under it.
- **Backend:**
  - the tick (250 ms) is plain property reads. Now Playing is republished only when the title,
    state or duration changes or the position jumps (the system extrapolates elapsed time from
    the rate; WWDC19 "Reaching the Big Screen with AirPlay 2"). The diagnosis is logged only
    when the route, playback state or item status changes;
  - every command publishes a fresh status at once;
  - `airplay_set_paused` and `cast_set_paused` replace the toggles;
  - seeks use `seekToTime:completionHandler:`, report the target until they finish, and log
    `airplay: seek confirmed` with the time taken; play/pause logs `airplay: play|pause
    confirmed` or `not confirmed by the player` after 3 s.
- **Frontend:**
  - `remoteStore.ts` holds the TV's state outside React state; only the remote screen
    subscribes (`useSyncExternalStore`);
  - a press shows at once: the store holds the asked-for state over the TV's reports until the
    TV reports it, or 3 s (seeks 6 s), then shows the TV's own state again; quick ±10 s presses
    add up from the held target;
  - Cast volume drags send at most every 150 ms, plus the final value; ↑/↓ and M set the Cast
    TV's volume;
  - the control bar is a plain translucent surface over the once-blurred backdrop.
- **AirPlay volume removed:** Apple documents `AVPlayer.volume` as the player's level relative to
  other audio, not a user volume, and during AirPlay video the TV plays the stream itself;
  there's no documented API for a Mac app to set the TV's volume. The TV's remote sets it.
- **Not verified on a device yet:** the confirmation times on the Apple TV, and Cast.
- **Device check, 15:46 (Apple TV):** hand-off play and seek were confirmed in 2.2 s, and the TV
  fetched about 2.5 s after taking the route. Later seeks during playback never got a completion
  handler call; the engine gave up after 8 s and the bar jumped back. Seeks now also count as
  done once the player's own time reaches the target (`seek_arrived`), and a give-up logs the
  player's time.
- **Quick skips as one seek:** the 15:46 run sent 13 seeks in 11 s; each makes the TV stop,
  refill and restart. Skips (buttons and keys) now show at once and reach the TV as one seek
  to the last target 350 ms after the last press (`createSeekSender`); a released drag seeks at
  once.
- **Seeking in single-file titles (16:09 and 16:13, Apple TV):** pause and play confirmed in
  0–45 ms. Seeks ahead never reached the TV: it only ever requested `bytes=0-` of the 731 MB MP4
  and stayed near the start; small seeks back (inside what it had downloaded) worked. The
  provider serves ranges (the Mac's player read mid-file ranges with 206 in under 0.6 s).
  Reloading the item at the target was tried and reverted: the TV opened the file from byte 0
  again and restarted the film (target 8:03, landed at 0:02). Seeking a progressive file over
  AirPlay needs a seekable format (HLS); not built yet.
- **Proxy diagnostics:** cast requests are logged on arrival, with a warning when the provider
  hasn't answered in 3 s, each reply's type and size, and a warning when the provider sends
  text where media was expected.
- **Live on the TV (16:01, reported: nothing on screen):** the TV fetched the playlist and six
  segments, all 200 in under 0.1 s, yet showed nothing. Not diagnosed yet.

## Contract: seekable films over AirPlay (VOD HLS), 2026-11-16

**Why.** On an Apple TV, a single-file title (one MP4) can't be seeked ahead over AirPlay: the
TV only ever requested `bytes=0-` and seeked within what it had downloaded; a reload at the
target restarted the film from 0 (16:09 and 16:13 runs). Apple's format for AirPlay video is
HLS, which the TV seeks by fetching the segment at the new position (seen working for live).

**Verified before building (scratchpad, 2026-11-16).**
- ffmpeg restarted at segment 15 of a 2-minute test film (keyframes every 10 s) produced
  segments of exactly 4.0 s whose timestamps continue the first run's (61.38 s vs 61.42 s).
- AVFoundation on the Mac (the media stack the Apple TV uses) loaded a full-length VOD
  playlist of those segments (duration 120 s), seeked to 90 s in 0.07 s and played on from
  89.95 s.

**Reuse.** `SessionRegistry` sessions and cast links (token, first-peer receiver, link close);
`probe_stream` for the duration; `ffmpeg_bin`; the proxy's local-file serving; the AirPlay
engine (unchanged: it gets a different URL).

**Missing behaviour.**
- `nova_media::vod_hls::VodHls`: a playlist covering the whole title in 4 s segments
  (`#EXT-X-PLAYLIST-TYPE:VOD`, exact durations, `#EXT-X-ENDLIST`), and segments made on demand
  by one ffmpeg that starts at the requested segment (`-ss`, `-output_ts_offset`, keyframes
  forced every 4 s, H.264 on VideoToolbox capped at 1080p, stereo AAC, MPEG-TS):
  - a segment already made is served from disk;
  - one just ahead of the encoder is waited for;
  - anything else restarts the encoder there;
  - the encoder pauses when it is 20 segments ahead of the player and resumes at 10 (no
    whole-film encode); segments more than 10 behind are deleted.
- Proxy routes `/stream/{token}/vod.m3u8` and `/stream/{token}/vod/{n}.ts` on the local and
  cast listeners; a cast link for a session with VOD HLS points at `vod.m3u8`.
- `airplay_engage` for a non-live title: registers the session without a remux and enables
  VOD HLS. If the provider's own stream is HLS, or the duration can't be read, it keeps
  today's link.

**Lifecycle.** The `VodHls` lives in the session; releasing the session kills ffmpeg
(`kill_on_drop`) and removes its temp dir. The session lock isn't held while waiting for a
segment.

**Resources.** One ffmpeg reading the provider (one upstream connection), hardware H.264
encode, at most about 30 segments on disk.

**UX.** Seeking and ±10 s on the TV remote screen reach the TV in about one segment fetch;
nothing changes for local playback.

**Tests.** Playlist shape and segment plan (pure); decisions (serve, wait, restart, pause,
resume); ffmpeg integration on a generated file (segment durations and timestamps); proxy
routes and the cast link URL; AVFoundation playing and seeking through the real proxy route.

**Non-goals.** Chromecast (MP4 seeking by ranges works there), multiple audio tracks,
subtitles on the TV, HDR passthrough.

**Results (2026-11-16).**
- Apple TV, real provider film (75 min): the TV fetched `vod.m3u8` and segments on demand. A
  drag to 5:50 asked for segment 87 directly and was confirmed at 349.9 s; a drag back to 5:31
  restarted the encoder at 82 and played on into segments already made (served in 0–1 ms).
- A far seek's first segment took 4.7–4.9 s on the provider. Measured locally against a
  throttled range server (25 Mbit/s, 150 ms per request): 3.45 s with and without a smaller
  probe; ffmpeg reads about 8.7 MB from the keyframe before the target, so the wait is the
  provider's throughput, not the probe. Segments within the encoder's lead come in 0–500 ms.
- AVFoundation on the Mac through the proxy route (1080p, 10 min): seeks ahead, back and to the
  end finished in 0.06–1.0 s, playing within about 1 s.

## The AirPlay receiver is a Samsung TV, and live HEVC (2026-11-16)

The AirPlay receiver tested throughout (192.168.1.224) is a **Samsung QRQ60** (Q60R, Tizen,
AirPlay 2, `srcvers=377.17.24.6`), not an Apple TV. The single-file seek findings above are
this TV's AirPlay player.

**Live: sound over a black picture.** The channel (BEINSPORTS 2) is HLS of HEVC 1080p50 in
MPEG-TS with AAC. Apple's HLS allows HEVC only in fMP4 tagged `hvc1`; given MPEG-TS, the
receiver plays the audio only. Reproduced on the Mac: AVFoundation loaded it with a sound
track only and decoded 0 video frames.

**Fix.** `SessionRegistry::register_for_airplay` repackages HEVC that would pass through as
HLS to fMP4 (`RemuxHls`, video copied, about 7% of a core). The remux now tags copied HEVC
`hvc1`, and its playlist is served with the init segment under `local/` like the segments:
ffmpeg's `-hls_base_url` doesn't apply to `#EXT-X-MAP`, so a player that fetches the init
first got a 404 and never started (the Samsung only ever re-fetched the playlist). Through the
proxy's AirPlay route, AVFoundation now plays the channel with a 1920×1080 video track and
decoded frames.
- Verified on the Samsung (17:05): the TV fetched `local/init.mp4` (was a 404) and the fMP4
  segments, and the user confirmed picture and sound on BEINSPORTS 2.
