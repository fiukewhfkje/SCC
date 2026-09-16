// swift-tools-version: 5.9
import PackageDescription

// Run the actual Watch delivery sources as native macOS tests. No simulator,
// Watch UI, signing, production UserDefaults, or production Keychain is involved.
let package = Package(
	name: "SCCCaptureWatch",
	platforms: [.macOS(.v14)],
	products: [.library(name: "SCCCaptureWatch", targets: ["SCCCaptureWatch"])],
	targets: [
		.target(
			name: "SCCCaptureWatch", path: "SCCCaptureWatch",
			exclude: ["ContentView.swift", "SCCCaptureWatchApp.swift", "Info.plist", "DictationAudio.swift", "DictationView.swift"],
			sources: [
				"Configuration.swift", "CaptureModels.swift", "CaptureQueueStore.swift",
				"CaptureCredentialStore.swift", "CaptureAPIClient.swift",
				"CaptureViewModel.swift", "DictationClient.swift", "DictationViewModel.swift",
			]),
		.testTarget(
			name: "SCCCaptureWatchTests", dependencies: ["SCCCaptureWatch"],
			path: "SCCCaptureWatchTests",
			exclude: ["Info.plist"]),
	]
)
