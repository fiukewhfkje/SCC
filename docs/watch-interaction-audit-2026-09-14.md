# Watch interaction audit — September 14, 2026

## Scope and result

Started from clean `main` at `0b43f83`. No commits, pushes, resets, backend deployment, or
user-data migration were performed. The signed app was installed over the existing physical
Watch app with the same bundle identifier, and the user confirmed the final multiline rendering
looks correct. Luna's old detached worktree was not modified. The device-specific root cause
was not proven beyond the observed ellipsis rendering.

The user confirmed that the simulator's text-entry tap succeeds where the physical Watch's
same tap fails. Preserve one-tap editing of the existing draft, native Scribble/dictation,
full multiline rendering, explicit backend Save and draft-only Clear.

## Recovered history

The reflog and `git fsck --full --no-reflogs --unreachable` recovered **24 intermediate
Watch commits** from September 5, ending at `9e87629`. Their Watch subtree is identical to
`79c87e7`. September 7 was therefore an integration boundary, not the date all its UI changes
were made. No local branch or stash retains additional Watch work. Common VS Code history
and Xcode UserData locations did not reveal another Watch source revision. Existing Xcode
build output supplies signed identity evidence, not an authoritative source history.

Important recovered transitions:

| Commit | Change | Implication |
| --- | --- | --- |
| `b53224b` | Widget extension, embedding, scheme, signing and URL metadata | Initial complication infrastructure; app ID changed to `com.example.scclite.scccapture.watch` |
| `a30a1d5` | Watch-only packaging and date-suffixed app ID | Current app identity established before later interaction experiments |
| `11736d4`, `83b1c25` | Extension suffix and app icon | Packaging/assets, no capture input change |
| `2e4ec4c`, `05d95a8` | Credential submit, then WatchKit entry | Credential entry changed independently of capture UI |
| `2d8347a`, `7105920` | Debug credential bootstrap | Debug setup path; Keychain implementation unchanged |
| `c732bd4`, `db330f0`, `c5bf2f5` | Preview, native Dictate helper, focus button, removal of broken Dictate button | Previous attempts already encountered input-presentation trouble |
| `5417743` | Keep text-entry result for explicit Save | User's requested draft/Save semantics established |
| `4d69aea`, `28cb126` | Editable draft box, native field styling | Input/layout experiments alongside complication work |
| `4cb8541`, `e15c5e1`, `a39eaf6` | Dedicated editor sheet, full preview/Clear, autofocus | Extra-editor-screen approach was tried, then removed |
| `9821ca4` | Tap preview calls WatchKit text input | Native helper used suggestions for an existing draft; not a bound prefilled editor |
| `6442614` | Complication refresh/identity work | No capture UI change |
| `84bbfe2` | Restored bound native TextField | Supports editing existing text; removed capture helper |
| `9dac1ad` | Native field above multiline preview | Closest earlier arrangement to this patch |
| `aa9c35e` | Preview moved above field to cover native chrome | Current overlay arrangement; unused capture helper reintroduced |
| `9e87629` | Final corner complication layout and build 7 | No capture view change |
| `79c87e7` | Integrated this exact Watch subtree | Cannot establish a new runtime regression merely from this commit date |
| `d113d03` | Direct capture request/acknowledgement contract | No view, scene, or button logic changes |

The extension target, embedding, WidgetKit entry point and URL are relevant complication
infrastructure. Credential entry, draft input, explicit Save behavior and Debug credential
bootstrap are independent changes. Later project edits mostly changed build versions and
extension identifiers during refresh attempts. There is still one SwiftUI `WindowGroup`.
Queue/Keychain implementations and retry/network lifecycle were not rewritten by this series.
No WatchConnectivity implementation was found.

## Evidence and unanswered questions

- The baseline simulator opened both credential input and the native draft editor. A native
  keyboard character returned into `model.draft`, appeared in the preview, and enabled both
  Save and Clear. This disproves a universal failure but does not disprove the user's Watch
  SE failure. Empty/whitespace drafts intentionally disable Save/Clear.
- LLDB on the baseline simulator returned `false` for
  `WKExtension.shared().visibleInterfaceController == nil`. The nil branch exists and was
  silent, but was not the observed simulator failure.
- Device metadata reports Apple Watch SE (`Watch6,10`), watchOS 26.6, current bundle ID
  `com.example.scccapture.watch.20260905`, version 1.0/build 7. The simulator uses a
  Series 11 on watchOS 26.5 and offers a keyboard the user's Watch does not have.
- Local signed build entitlements identify team `TEAMID0000` and the current app ID.
  The signed simulator retained a deliberately invalid test credential across app replacement
  and relaunch without bootstrap. The initial unsigned simulator was not suitable Keychain
  evidence. Physical Watch Keychain contents were not read or changed. No current-install
  persistence regression has been established, so storage and signing are untouched.
- Production `/capture` returned HTTP 401 and the expected unauthorized JSON to an empty,
  unauthenticated POST. Wrangler read-only inspection reports deployed version
  `ad41a762-f634-4258-8410-009db90e0613` at 100%, tagged with `df45b7b`'s full Git hash.
  That source handles both `/capture` and `/inbox/capture`, returning canonical `task.task_id`
  plus an `entry.id` compatibility acknowledgement. Both historical Watch client contracts
  match that source. Build 7 alone cannot identify which client source is installed because
  `d113d03` did not bump it. No authenticated end-to-end capture was sent to production.

## Patch

Restore the multiline preview arrangement from `9dac1ad`. Keep the native bound `TextField` as
the hit target, but make its text and cursor transparent and render one non-interactive `Text`
preview above the same field area. The draft then remains one-tap editable while the visible
text wraps across lines instead of using the field's ellipsis rendering. Keep Save/Clear
bindings, validation, exact-text preservation, queue, retries, scene, complication, identity
and backend unchanged. Report credential-controller unavailability in an alert instead of
silently ignoring the tap.

A preview Button that programmatically focused the field was tested and discarded when it did
not present native input. The final arrangement uses one visible preview and one transparent
native hit target; it does not render two copies of the draft. Visual simulator iteration was
stopped at the user's request.

## Validation

- Baseline: 5 Watch unit tests passed on watchOS 26.5 simulator.
- Interaction patch before the final rendering-only change: 8 Watch unit tests passed, 0
  failures/skips. Added exact multiline edit/explicit Save, Clear preserving queued data, and
  local-save failure retaining the draft coverage.
- Watch app and embedded complication: watchOS device SDK Debug build passed, signing disabled.
- Test target: watchOS device SDK compilation checked separately (see final task response).
- Final rendering-only patch: Watch app, test target, and signed generic watchOS builds passed;
  the signed app was installed and launched on the affected physical Watch.
- No iPhone target exists in this project.
- `git diff --check` passed. Protected complication/project/assets/storage/network/backend paths
  have no diff. No backend change required repository backend verification.

Local logs/results: `/tmp/scc-watch-final-tests.log`, `/tmp/scc-watch-device-build.log`,
`/tmp/scc-watch-device-tests-build.log`, `/tmp/scc-watch-render-build.log`,
`/tmp/scc-watch-render-tests-build.log`, `/tmp/scc-watch-render-signed.log`, and
`/tmp/scc-watch-audit-tests/Logs/Test/`.

## Physical acceptance and system input limitations

The final rendering patch was installed over the existing bundle without uninstalling it or
changing its identity. The user confirmed the multiline result looks correct after the earlier
physical interaction checks. Full offline retry, lock/unlock credential continuity, and an
authenticated production capture were not re-run during the rendering-only pass.

The app does not send an iPhone keyboard notification. Apple documents that native Watch text
entry can use the paired iPhone's continuity keyboard. No supported suppression setting was
found in the public Watch text-input APIs. Eliminating that system notification cannot be
claimed as part of this code patch; it requires checking the phone's system notification
preferences. No phone settings were changed.

References: [Apple Watch text entry](https://support.apple.com/en-euro/guide/watch/apdaf7837856/watchos),
[Apple keyboard guidance](https://developer.apple.com/design/human-interface-guidelines/virtual-keyboards),
[SwiftUI/WidgetKit migration](https://developer.apple.com/documentation/technotes/tn3157-updating-your-watchos-project-for-swiftui-and-widgetkit).
