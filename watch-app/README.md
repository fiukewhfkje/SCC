# SCC Capture for Apple Watch

This native watchOS app is a narrow raw-text capture client for the existing SCC Lite
`POST /inbox/capture` route. It has one text field, saves the exact text locally before
networking, and retries queued captures until the Worker confirms a non-empty inbox entry ID.
It does not browse tasks, choose a course, classify the text, or call ChatGPT.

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
   `Captured · synced` only after the Worker returns a confirmed entry ID.

The endpoint is configured in `SCCCaptureWatch/Configuration.swift` and points at the existing
production Worker capture route. The Chromebook and Watch clients therefore share the same
server-side inbox, idempotency, retention, and explicit-import behavior.

## Physical install checklist

Open `SCCCaptureWatch.xcodeproj` in Xcode, select the `SCCCaptureWatch` Watch target, choose the
developer team/signing identity, pair and trust the Watch if prompted, enable Developer Mode,
select the paired Watch, and Run. Confirm one capture appears through the existing
`get_inbox_entries` preview before importing it explicitly.
