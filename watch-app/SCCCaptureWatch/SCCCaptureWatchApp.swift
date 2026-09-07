import SwiftUI
import WidgetKit

@main
struct SCCCaptureWatchApp: App {
	init() {
		WidgetCenter.shared.reloadAllTimelines()
		WidgetCenter.shared.reloadTimelines(ofKind: "SCCCaptureComplication")
	}

	var body: some Scene {
		WindowGroup {
			ContentView()
		}
	}
}
