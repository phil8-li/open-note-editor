#if canImport(UIKit)
import SwiftUI

@main
struct NotesLabApp: App {
    private let config = NotesLabConfig.parse()

    var body: some Scene {
        WindowGroup {
            NotesLabRootView(config: config)
        }
    }
}
#endif
