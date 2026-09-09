# SCC Capture for Apple Watch

This native watchOS app is a narrow raw-text capture client for the existing SCC Lite
`POST /capture` route. It shows the complete draft in a scrollable multi-line preview;
tapping that preview opens Watch’s native text-input controller directly. Clear discards only the
current unsaved draft, while Save is the explicit capture/sync action. The app saves exact text
locally before networking and retries queued captures until the Worker confirms a non-empty canonical todo
ID.
It does not browse tasks, choose a course, classify the text, or call ChatGPT.

The `SCCCaptureComplication` target is a minimal WidgetKit complication extension. It uses a
single static entry with no network or SCC state, and its `scccapture://capture` widget URL opens
the app’s only scene, which is the quick-capture screen. Its corner layout is an icon-only
square-and-pencil mark; it intentionally has no curved widget label. It supports accessory
circular, corner, and rectangular families.

## Build and test compilation

From this directory on a Mac with Xcode installed:

```sh
xcodebuild -project SCCCaptureWatch.xcodeproj -target SCCCaptureWatch -sdk watchos \
  -configuration Debug CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
xcodebuild -project SCCCaptureWatch.xcodeproj -target SCCCaptureWatchTests -sdk watchos \
  -configuration Debug CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
```

The test target covers queue persistence, exact raw text, retry preservation, and removal only
after a confirmed acknowledgement. Run the test target on a paired physical Watch or an
installed watchOS simulator runtime when available.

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
credential in the secure setup field and save it; it is stored only in the Watch Keychain.
Confirm one capture appears immediately in ordinary planning as a GENERAL todo.
