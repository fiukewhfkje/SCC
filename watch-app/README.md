# SCC Capture for Apple Watch

This native watchOS app is a raw-text capture client for the existing SCC Lite
`POST /capture` route. The scrollable multiline draft opens foreground SCC AI dictation.
The compact square-and-pencil Text Input control beside Save/Clear is the existing native
bound `TextField`, preserving editing, Scribble and Apple Dictation. Both paths update the
same draft; neither uploads a capture until Save. Done appends finalized AI text; Cancel
retains the exact pre-session draft. Clear affects only the unsaved draft.

Dictation uses in-memory mono PCM16 at 16 kHz, HTTPS chunks compatible with physical watchOS,
and a backend Nova-3 realtime WebSocket through Workers AI. AI Quota appears below the
operational status. Server-side UTC daily accounting blocks new sessions at 95% and finalizes
active sessions near 98%. Native input, Save and Clear remain available. An em dash means
quota could not be fetched; the backend still enforces limits.

The app saves exact capture text locally before networking and retries queued captures until
the Worker confirms a non-empty canonical todo ID. It does not browse tasks, choose a course,
classify or rewrite text, or call ChatGPT. See
[AI dictation handoff](../docs/watch-ai-dictation-2026-09-16.md) for protocol, accounting,
validation, and physical acceptance details.

The `SCCCaptureComplication` target is a minimal WidgetKit complication extension. It uses a
single static entry with no network or SCC state, and its `scccapture://capture` widget URL opens
the app’s only scene, which is the quick-capture screen. Its corner layout is an icon-only
square-and-pencil mark in a 24-point square with aspect-fit scaling and no background or curved widget label. It supports accessory
circular, corner, and rectangular families.

Every family declares a clear WidgetKit container background. This is separate from
`AccessoryWidgetBackground`: omitting `containerBackground(for: .widget)` makes WidgetKit
overlay a development warning, which can obscure the icon in the small corner slot.

## Build and test compilation

From this directory on a Mac with Xcode installed:

```sh
python3 check_widget_contract.py
xcodebuild -project SCCCaptureWatch.xcodeproj -target SCCCaptureWatch -sdk watchos \
  -configuration Debug CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
xcodebuild -project SCCCaptureWatch.xcodeproj -target SCCCaptureWatchTests -sdk watchos \
  -configuration Debug CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
```

The widget contract guard requires the shared outer view to declare its WidgetKit
container background, so removing it or moving it into only one family fails the
check. It does not render SwiftUI. After changing complication layout, install on
the physical Watch and verify the selected corner shows the pencil (no warning
symbol/text) and tapping it opens SCC Capture. A running extension process alone
does not establish that WidgetKit rendered its content.

Run delivery regression tests natively on macOS, without a simulator or GUI:

```sh
cd watch-app # from repository root
swift test
```

The Swift package compiles the same model, API, credential, and queue sources as the
Watch target. Tests use injected credentials, isolated UserDefaults suites, a virtual
retry clock, controlled uploaders, and URLProtocol responses; they never send real
captures or touch the production Keychain. The Xcode test target also contains these
tests. CLI build success is not physical delivery verification.

## One-time provisioning

1. Keep the existing Worker secret `SCC_INBOX_CAPTURE_SECRET` in Cloudflare's secret store.
2. Obtain that same secret through the operator's approved secure password channel; do not put
   it in Git, screenshots, logs, or the app source.
3. Install and open the Watch app, enter the secret at the one-time credential screen, and save
   it. The app stores it in the Watch Keychain (`WhenUnlockedThisDeviceOnly`).
4. Type a short note and tap Save. The note is marked `Captured` immediately and becomes
   `Captured · synced` only after the Worker returns a confirmed todo ID.

The endpoint is configured in `SCCCaptureWatch/Configuration.swift` and points at the existing
production Worker capture route. The Chromebook and Watch clients therefore share the same
direct ACTIVE GENERAL todo creation and stable-ID retry behavior. Full capture text and provenance are retained; no import step is required.

## Signing and launch

The app, complication, and test targets use automatic signing for the locally available Personal
Team `TEAMID0000`. The shared `SCCCaptureWatch` scheme builds the app and its embedded complication
and launches `ContentView` directly; there is no home or dashboard screen.

If Xcode reports `No Account for Team TEAMID0000`, add the Apple ID that owns the local Apple
Development identity in Xcode Settings > Accounts. No production capture credential belongs in
Xcode signing settings or the repository.

## Physical install checklist

Open `SCCCaptureWatch.xcodeproj` in Xcode, select the shared `SCCCaptureWatch` scheme, choose the
paired Watch when it is available, and Run. On first launch, enter the existing capture-only
credential through Enter credential; it is stored only in the Watch Keychain.
Confirm one capture appears immediately in ordinary planning as a GENERAL todo.

## Interaction regression verification

The September 14 audit and recovered intermediate history are recorded in
[`docs/watch-interaction-audit-2026-09-14.md`](../docs/watch-interaction-audit-2026-09-14.md).
The interaction patch still needs confirmation on the affected physical Watch; passing model
tests or opening input on a Series 11 simulator does not establish that it works on a Watch SE.

On the affected Watch, verify one tap opens Scribble/dictation from both an empty preview and
an existing multiline draft. Append text, finish input, and confirm the entire draft is shown
with no duplicate field or ellipsis. Cancelling input must preserve the previous draft.
Save must queue the exact text and clear the draft; Clear must affect only the unsaved draft.
Check offline Save, retry after reconnecting, credential retention after relaunch, and launch
from the existing complication. Do not uninstall the app to test an update: keep its identity,
Keychain and pending queue intact.

Native text entry may offer the paired iPhone's system continuity keyboard. SCC sends no
keyboard notification, and its Watch input APIs expose no notification-suppression setting.
See [Apple's text-entry guide](https://support.apple.com/en-euro/guide/watch/apdaf7837856/watchos).

## Capture reliability invariants (September 15)

1. The local queue is authoritative until a valid backend acknowledgement.
2. Pending captures survive relaunch and compatible in-place updates.
3. One capture's UUID and derived mutation ID are immutable; every retry reuses them.
4. Delivery failure never removes an item. A lost response after commit is safe:
   retry returns the same canonical task through backend idempotency.
5. One worker drains the queue. Lifecycle, Save, path, and explicit retry triggers
   coalesce and never cancel an active upload. The initial send has no backoff.
6. Failures schedule 5, 10, 20, 40, 80, 160, then 300-second retries, capped at
   five minutes. Missing/rejected credentials retry at five minutes. Activation,
   connectivity recovery, and new saves can expedite the sleeping timer.
7. Timers run while the app can execute. watchOS suspension is not a guaranteed
   background-delivery window; activation/relaunch always initiates another drain.
8. Every pass rereads Keychain. Temporary unavailability is distinct from missing
   credentials and server rejection. Accessibility, service, account, and stored
   value remain unchanged. DEBUG bootstrap only writes when the item is missing.
9. The queue key `scc.capture.queue.v1`, Codable layout, bundle ID, and Keychain
   identifiers must remain compatible unless an intentional migration is tested.
10. UI/complication changes must keep these delivery tests green and must not change
    persistence or delivery semantics without explicit reason.

The URLSession waits for connectivity with a 30-second request / 60-second resource
limit. Endpoint, source, body fields, and authentication format are unchanged.

Diagnostics retain the latest 40 events in memory: durable enqueue, upload start,
credential unavailability, success, and classified failures, with mutation ID,
attempt number, timestamp, trigger, destination host/path, queue counts and HTTP
failure status. System debug logs use subsystem `com.scclite.scccapture.watch`,
categories `delivery` and `transport`; the latter records HTTP response status.
No capture text, credential, headers, or response bodies are logged. An upload-start
record proves client dispatch, not that the Worker received the request; canonical
backend receipts remain the evidence of commit.

Confirmed code defects in the previous model: cancel/restart could strand a queue,
there was no timed retry after failure, Keychain was not reread after initialization,
and DEBUG bootstrap could overwrite a persisted credential. None individually proves
what happened to the two pre-existing captures. Tests cover the initial-send path,
including events arriving before the first task starts, as well as retry overlap.
Physical verification remains necessary. Do not recreate the old captures or clear
state to test recovery. Verify those first, then test one fresh capture.

Apple API references: [connectivity waiting](https://developer.apple.com/documentation/foundation/urlsessionconfiguration/waitsforconnectivity)
and [Keychain accessibility](https://developer.apple.com/documentation/security/restricting-keychain-item-accessibility).

After successful synchronization, “Captured · synced” returns to “Ready” after 5 seconds. A newer capture, error, credential action, or active upload cancels that status reset. The display timer never alters the queue or delivery scheduler.
