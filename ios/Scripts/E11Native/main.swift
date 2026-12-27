// The native half of verify-e11-roundtrip.mjs. Compiled together with ios/Sources/NotesCore.
// native <note.json> <operations.json> <operation id> <output.json>
import Foundation

let arguments = CommandLine.arguments
guard arguments.count == 5 else { fatalError("usage: native <note> <operations> <operation id> <output>") }

let source = try Data(contentsOf: URL(fileURLWithPath: arguments[1]))
let list = try NoteJSON.parse(Data(contentsOf: URL(fileURLWithPath: arguments[2]))).arrayValue ?? []
var file = try NoteDocumentCodec.decode(source)
if !list.isEmpty {
    var ledger = NoteOperationLedger()
    let context = NoteOperationContext(scope: NoteScope(accountID: "acct-alpha", workspaceID: "main"), documentID: "1", baseVersion: NoteVersion(rawValue: "v1"),
                                       operationID: NoteOperationID(rawValue: arguments[3]))
    guard case .applied(let next, _) = try NoteOperationEngine.apply(list.map { try NoteOperation(json: $0) }, to: file, context: context, ledger: &ledger) else {
        fatalError("The operations were not applied")
    }
    file = next
}
try NoteDocumentCodec.encode(file).write(to: URL(fileURLWithPath: arguments[4]))
// The digest must be the one that the web engine would record.
print(NoteOperationEngine.digest(try list.map { try NoteOperation(json: $0) }))
