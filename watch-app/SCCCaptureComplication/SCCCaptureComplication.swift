import SwiftUI
import WidgetKit

struct SCCCaptureComplicationEntry: TimelineEntry {
	let date: Date
}

struct SCCCaptureComplicationProvider: TimelineProvider {
	func placeholder(in context: Context) -> SCCCaptureComplicationEntry {
		SCCCaptureComplicationEntry(date: Date())
	}

	func getSnapshot(in context: Context, completion: @escaping (SCCCaptureComplicationEntry) -> Void) {
		completion(SCCCaptureComplicationEntry(date: Date()))
	}

	func getTimeline(
		in context: Context,
		completion: @escaping (Timeline<SCCCaptureComplicationEntry>) -> Void
	) {
		let entry = SCCCaptureComplicationEntry(date: Date())
		completion(Timeline(entries: [entry], policy: .never))
	}
}

struct SCCCaptureComplicationView: View {
	@Environment(\.widgetFamily) private var family
	let entry: SCCCaptureComplicationProvider.Entry

	var body: some View {
		Group {
			switch family {
			case .accessoryCorner:
				// Corner complications are rendered by the watch face, not inside
				// an arbitrary SwiftUI-sized rectangle. Keep this as the large,
				// circular corner style: no widget label and no infinite frame.
				ZStack {
					AccessoryWidgetBackground()
					Image(systemName: "square.and.pencil")
						.font(.title3.bold())
						.widgetAccentable()
				}
			case .accessoryCircular:
				ZStack {
					AccessoryWidgetBackground()
					Image(systemName: "square.and.pencil")
						.font(.title3.bold())
						.widgetAccentable()
				}
			case .accessoryRectangular:
				HStack(spacing: 6) {
					Image(systemName: "square.and.pencil")
						.font(.system(size: 18, weight: .semibold))
						.widgetAccentable()
					Text("Capture")
						.font(.headline)
						.lineLimit(1)
				}
			default:
				Label("Capture", systemImage: "square.and.pencil")
					.font(.headline)
			}
		}
		.widgetURL(URL(string: "scccapture://capture")!)
		.accessibilityLabel("SCC Capture — open quick capture")
	}
}

#Preview("Corner", as: .accessoryCorner) {
	SCCCaptureComplication()
} timeline: {
	SCCCaptureComplicationEntry(date: .now)
}

@main
struct SCCCaptureComplication: Widget {
	// Keep the kind stable so the active face slot updates this complication
	// instead of retaining a separate, stale widget configuration.
	let kind = "SCCCaptureComplication"

	var body: some WidgetConfiguration {
		StaticConfiguration(kind: kind, provider: SCCCaptureComplicationProvider()) { entry in
			SCCCaptureComplicationView(entry: entry)
		}
		.configurationDisplayName("SCC Capture")
		.description("Open SCC quick capture.")
		.supportedFamilies([
			.accessoryCircular,
			.accessoryCorner,
			.accessoryRectangular,
		])
	}
}
