# Watch realtime AI dictation — September 16, 2026

## Starting state and preserved behavior

Started on clean `main`, HEAD `edcae4a23decb257b74a34dd39f6c5ad1ef17186`, equal to
`origin/main` after fetch. No unrelated work was present. Read Watch README,
September 14 interaction audit, September 15 capture/equivalence handoff, Worker README,
verification script, and the pre-traffic deployment gate. Targets are SCCCaptureWatch,
SCCCaptureWatchTests, and SCCCaptureComplication; minimum watchOS 10.0.

The working draft surface was a transparent multiline native SwiftUI TextField bound to
`CaptureViewModel.draft`, over a non-interactive full-text preview. Earlier programmatic
focus and WatchKit suggestions approaches had regressed existing-text editing. That same
native field is now the square-and-pencil Text Input hit target left of Save and Clear.
The large multiline preview is a single plain Button opening the SCC dictation sheet.
Physical touch/layout acceptance remains separate from successful compilation.

Save, Clear, capture request/auth/acknowledgement, queue schema/key, Keychain service/account,
lifecycle retry, backend capture semantics, bundle IDs, entitlements, and complication
implementation are preserved. Only the requested successful-sync display timer changes
from 10 seconds to 5 seconds, with its existing race regression updated. Build is 10.

## Watch implementation

`DictationClient` uses ephemeral URLSession HTTPS requests with the existing Keychain capture
credential. `DictationAudio` uses AVAudioEngine and AVAudioConverter, foreground-only,
16 kHz mono signed little-endian PCM16. Microphone permission uses AVAudioApplication;
NSMicrophoneUsageDescription is the only privacy configuration addition. No background
recording capability, raw recording file, audio log, or new secret is added.

The audio tap converts hardware sample rate and buffers at most four seconds in memory.
One task sends chunks (up to one second each), paced approximately every 600 ms plus network
latency. Slow networking fails safely at the buffer bound rather than accumulating recordings.
No automatic transcription retry is tied to the capture queue.

`DictationViewModel` snapshots baseDraft and holds final/interim session strings. Backend
snapshots replace the latter strings; provisional tokens are never appended into the main
draft. Joining adds a space only when needed, preserves existing whitespace/newlines, and
avoids spaces before punctuation. There is no generative rewriting. The sheet uses Watch
system buttons, Cancel/Done, multiline text and a small microphone/status label.

Done stops capture immediately, drains already-buffered audio, then requests finalization.
Backend finalization is bounded at four seconds; the whole Watch Done flow is bounded at
eight seconds. Only confirmed final text is committed; no automatic Save. A failure stops
the microphone, discards interim text, and offers Done to accept the safe final portion or
Cancel to retain the exact original. Background dismissal cancels; audio interruptions stop
recording and offer review. All exits clean up the audio session and backend stream.

## Backend and supported transport

[Apple TN3135](https://developer.apple.com/documentation/technotes/tn3135-low-level-networking-on-watchos)
restricts low-level Watch networking, including URLSessionWebSocketTask, to specific use
cases. This dictation client uses supported high-level HTTPS. The server keeps a genuine
continuous Nova-3 WebSocket, so chunks are not independent batch transcription requests.
Latency and paired/unpaired connectivity must still be measured on the physical Watch.

Routes: GET `/dictation/quota`; POST `/dictation/start`, `/dictation/audio?id=…&seq=…`,
`/dictation/finish?id=…`, `/dictation/cancel?id=…`. Every route checks the existing capture
Bearer credential with the existing constant-time comparison. No client-supplied model,
price, duration, option, vocabulary, or quota value is trusted. Audio is bounded at 64 KB
per request, PCM alignment is checked, and sequence/hash checks reject reordered or changed
replays. Repeated identical last chunks do not retranscribe or recharge.

`DictationService` lives in a dedicated named instance `watch-dictation-v1` of the existing
SccAuthState Durable Object namespace. It never touches existing auth instances, auth alarms,
or the capture database. This avoids a new migration/namespace. Serialized requests prevent
simultaneous starts and reservation races; only one dictation can be active for this deployment.
No database rewrite or new dependency is required. Existing agents dependencies were inspected;
a full voice-agent framework would add unnecessary behavior to this small streaming adapter.

Workers AI is reached through the managed `AI` binding, with no Cloudflare account token in
Watch code. The backend owns the centralized keyterm bank and Nova options: English `en-US`,
`linear16`, sample_rate 16000, one channel, interim_results, punctuate, smart_format, numerals,
500 ms endpointing and vad_events. No diarization, sentiment, topics, or other enrichment.
The full keyterm array follows the [Cloudflare provider correction](https://github.com/cloudflare/agents/pull/2004),
not the older implementation that silently sent only the first term. No external source was
copied. Backend tests assert the full vocabulary is passed.

[Cloudflare Nova-3 reference](https://developers.cloudflare.com/workers-ai/models/nova-3/)
and [Workers AI bindings](https://developers.cloudflare.com/workers-ai/configuration/bindings/)
were checked. `is_final` results append once by time range; interims replace prior interims.
Speech-final endpointing is not mistaken for full-session completion. Done uses the documented
[Deepgram CloseStream](https://developers.deepgram.com/docs/close-stream) control message,
which flushes buffered audio, emits final results and summary Metadata, and closes the stream.
Missing final confirmation produces a review warning. Upstream failure never modifies captures.
Open timeout is eight seconds, idle timeout twenty seconds, and closed-session text is dropped
after a thirty-second replay window. Transcripts/audio are never persisted in the DO.

## Quota accounting

Verified [Cloudflare pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/):
10,000 free neurons per day, reset at 00:00 UTC. Nova-3 realtime costs 836.36 neurons/audio-minute
($0.0092/minute); HTTP batch has a different rate and is not used. Thus 95% is approximately
11.36 audio minutes and 98% approximately 11.72 minutes. Central constants are in `dictation.ts`.

This is server-calculated dictation consumption, not a Cloudflare dashboard API readout. It
assumes this deployment's dictation is the only Workers AI workload. Accepted PCM byte count
determines duration; wall time or client claims do not. Silence PCM counts as audio. Before
forwarding, five-second usage reservations are persisted; unused bytes are refunded on orderly
termination. A crash/eviction may conservatively overcount up to five seconds, never reopen
already-consumed quota. Normal operation writes roughly once per five seconds, plus settlement.

At 95% no new session opens. An existing session continues beyond 95%, but the last chunk is
trimmed to a PCM sample boundary at 98%, then finalized. The remaining 2% covers metering
variation. UTC rollover finalizes the old stream; next-day accounting starts at zero. Quota is
refreshed on activation and sheet dismissal, not continuously polled on the main screen.
The operational status stays intact and AI Quota is its own line. Unknown quota shows an em dash;
server enforcement remains authoritative. A blocked empty draft explains native input remains
available; nonempty drafts are never replaced with a quota message.

## Validation and shipping record

- Native Swift tests exercise real delivery/dictation state logic without simulator: 29 passed.
- `./verify.sh`: 339 Node tests, 190 Worker tests, 15 Worker certification tests and two
  source-rotation certification tests passed; benchmark self-test, Apps Script/frontend tests,
  syntax checks, TypeScript check, lint and Wrangler dry run passed. Lint retains one preexisting
  `_meta` warning in measure-mcp-interface.mjs.
- Worker tests use a mock upstream WebSocket and isolated DOs; remote bindings are disabled.
- Generic physical watchOS Debug build and signed build passed. Existing WKExtension deprecation
  remains in credential entry; no unrelated input refactor was made.
- Simulator tests: skipped because Simulator use is explicitly prohibited. No simulator boot,
  GUI automation, screen capture, Computer Use or AppleScript was used.
- Signed build command: `xcodebuild -project watch-app/SCCCaptureWatch.xcodeproj -scheme
  SCCCaptureWatch -destination 'generic/platform=watchOS' -configuration Debug
  -derivedDataPath /tmp/scc-ai-watch-build build`.
- Physical Watch SE (Watch6,10, watchOS 26.6) initially listed disconnected, then CLI connected
  through localNetwork. No physical iPhone was visible at initial inspection.
- Logs are under `/tmp/scc-dictation-*` and `/tmp/scc-ai-*`. Deployment/install outcome is recorded
  below after shipping. Backend promotion must pass the existing SCHOOL pre-traffic gate.
  That gate now narrowly permits the newly required `AI` binding with type `ai`; all existing
  binding/secret/runtime/source checks remain.

## Physical acceptance checklist

On the actual Watch: verify familiar layout, full multiline draft, and the new native-input
icon. Tap the empty box, allow microphone access, speak an SCC task, observe live text, and tap
Done. Confirm review without upload, then dictate more and verify natural append without
duplicates. Use Text Input to edit existing text with Scribble and Apple Dictation. Cancel a
second AI session and confirm the exact prior draft remains. Check Save, Clear, offline retry,
credential continuity, and Ready after five seconds. Check interruption/network-loss behavior,
separate AI Quota line, and paired/unpaired network latency. Quota boundaries are covered by
isolated tests; do not consume production quota solely to force the boundary.

## Shipped outcome

Feature commit: `e44d818926ea5118e719dc296959d08811cd9b14`, committed directly on main and
pushed to origin/main. No unrelated work was present or overwritten.

Uploaded with `npx wrangler versions upload --keep-vars --tag <feature-commit>`, preserving
existing remote variables and secrets. Candidate `18336ed7-0283-45c6-b387-fb9002aed9e1`
passed `deploy:pretraffic-school-guard` against previous production
`c065a877-6627-42a3-beb5-d06f2cb82b4a`, then was promoted with
`npx wrangler versions deploy 18336ed7-0283-45c6-b387-fb9002aed9e1@100% --yes`.
Read-only live reliability verification reported PASS, HEALTHY, integrity true, 17 tools,
17 output schemas, six schema checks, zero failures, and the expected deployed version.
Unauthenticated `/dictation/quota` returned 401. The existing SCC_BUILD_COMMIT variable
still reports the older `d779940…` value; the uploaded version tag records the correct
feature SHA. This preexisting metadata discrepancy was preserved to avoid expanding the
strict deployment configuration gate during feature rollout.

Signed build 10 was installed in place using `xcrun devicectl device install app` on the
physical Watch. The first tunnel attempt timed out; the second succeeded. CLI launch succeeded
(PID 874), and a subsequent app inventory confirmed bundle version 10 with the original bundle
identifier. No uninstall, queue deletion, Keychain reset, or credential replacement occurred.

Final targeted checks after cleanup changes: seven dictation Worker tests and 29 Swift tests
passed; signed app and watchOS test-target compilation passed. Code-signature verification
passed. Real microphone recognition, physical touch layout, and native Scribble/editor
acceptance are not yet verified. No authenticated production AI stream was exercised by
CLI because the capture credential is only provisioned on the Watch, not in the local
operator credential file. User Watch testing is the remaining end-to-end check.

For follow-up backend inspection, record the approximate test time and one identifiable
saved note. Check canonical WATCHOS capture/receipt existence and uniqueness through the
existing read-only operator interface; do not recreate or delete the user's note. Live Worker
request outcomes can diagnose AI start/audio/finish errors. If logs do not retain enough detail,
repeat one session while a filtered CLI tail is active, without logging audio or transcripts.
