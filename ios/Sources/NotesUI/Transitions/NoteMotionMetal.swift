#if canImport(UIKit) && canImport(Metal)
import Foundation
import Metal
import NotesCore
import QuartzCore

/// Matches the four float4 fields in MotionLine. Immutable after upload.
struct MotionStrip: Sendable {
    var band = SIMD4<Float>.zero
    var bounds = SIMD4<Float>.zero
    var timing = SIMD4<Float>.zero
    var marker = SIMD4<Float>.zero
}

struct MotionPlane: Sendable {
    let bytes: Data
    let width: Int
    let height: Int
    let stride: Int
    let format: MTLPixelFormat
}

struct MotionScene: Sendable {
    var atlas: MotionAtlas?

    func plane(_ capture: MotionCapture, incoming: Bool) -> MotionPlane {
        if let atlas { return atlas.plane(capture, incoming: incoming) }
        return MotionPlane(bytes: capture.bytes, width: capture.geometry.pixelWidth, height: capture.geometry.pixelHeight,
                           stride: capture.stride, format: .rgba8Unorm)
    }
    let style: NoteFormatTransitionStyle
    var frame: [SIMD4<Float>]
    var lines: [MotionStrip] = []
    var speed: Double = 1

    init(style: NoteFormatTransitionStyle, viewport: SIMD4<Float>, field: SIMD4<Float>, ink: SIMD4<Float>,
         gain: Float, seed: UInt32) {
        self.style = style
        let offset = NoteMotionNoise.seedOffset(seed)
        let colors = viewport.w > 0 ? NoteMotionSpec.siriWaveSpectrumDark : NoteMotionSpec.siriWaveSpectrumLight
        frame = [viewport, SIMD4(0, 0, 0, gain), field, ink, SIMD4(Float(offset.x), Float(offset.y), 0, 0)]
        for color in colors {
            let lab = NoteMotionMath.srgbToOklab(color)
            frame.append(SIMD4(Float(lab.r), Float(lab.g), Float(lab.b), 0))
        }
    }

    func uniforms(progress: Double) -> [SIMD4<Float>] {
        var copy = frame
        copy[1].x = Float(progress)
        copy[1].y = Float(NoteMotionSiriWave.front(at: progress, speed: speed))
        copy[1].z = Float(NoteMotionInk.glideProgress(elapsedMs: progress * NoteMotionSpec.inkDurationMs))
        copy[4].z = Float(lines.count)
        if style == .blueprint {
            let state = NoteMotionBlueprint.lineState(at: progress, normY: 0.5, isPromotedHeading: false)
            copy[5] = SIMD4(Float(state.sourceOpacity), Float(state.reveal), Float(state.revealOpacity), Float(state.tint))
        }
        return copy
    }
}

/// A command queue, two private textures and one pipeline, owned by a single playback.
/// This encoder is also the path exercised by offscreen Metal picture comparisons.
final class MotionMetalProgram {
    private let queue: any MTLCommandQueue
    private let pipeline: any MTLRenderPipelineState
    private let old: any MTLTexture
    private let new: any MTLTexture
    private let strips: (any MTLBuffer)?
    private let scene: MotionScene

    private static func library(_ device: any MTLDevice) -> (any MTLLibrary)? {
        #if SWIFT_PACKAGE
        if let compiled = try? device.makeDefaultLibrary(bundle: .module) { return compiled }
        if let url = Bundle.module.url(forResource: "NoteMotionShaders", withExtension: "metal"),
           let code = try? String(contentsOf: url, encoding: .utf8) {
            return try? device.makeLibrary(source: code, options: nil)
        }
        #endif
        return device.makeDefaultLibrary()
    }

    /// Never use buffer.makeTexture here: simulator drawables require a real private texture.
    private static func upload(_ image: MotionPlane, device: any MTLDevice, command: any MTLCommandBuffer) -> (any MTLTexture)? {
        let width = image.width, height = image.height
        let desc = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: image.format, width: width, height: height, mipmapped: false)
        desc.storageMode = .private
        desc.usage = .shaderRead
        guard let texture = device.makeTexture(descriptor: desc),
              let staging = image.bytes.withUnsafeBytes({ bytes in
                  bytes.baseAddress.flatMap { device.makeBuffer(bytes: $0, length: bytes.count, options: .storageModeShared) }
              }), let blit = command.makeBlitCommandEncoder() else { return nil }
        blit.copy(from: staging, sourceOffset: 0, sourceBytesPerRow: image.stride, sourceBytesPerImage: image.stride * height,
                  sourceSize: MTLSize(width: width, height: height, depth: 1), to: texture, destinationSlice: 0, destinationLevel: 0,
                  destinationOrigin: MTLOrigin(x: 0, y: 0, z: 0))
        blit.endEncoding()
        // Only the command retains staging from here until completion of the blit.
        return texture
    }

    init?(device: any MTLDevice, scene: MotionScene, source: MotionCapture, target: MotionCapture,
          format: MTLPixelFormat = .bgra8Unorm) {
        guard let library = Self.library(device), let queue = device.makeCommandQueue(),
              let command = queue.makeCommandBuffer(),
              let old = Self.upload(scene.plane(source, incoming: false), device: device, command: command),
              let new = Self.upload(scene.plane(target, incoming: true), device: device, command: command) else { return nil }
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.colorAttachments[0].pixelFormat = format
        if scene.style == .ink || scene.style == .blueprint {
            guard !scene.lines.isEmpty else { return nil }
            let prefix = scene.style == .ink ? "motionInk" : "motionBlueprint"
            descriptor.vertexFunction = library.makeFunction(name: prefix + "Vertex")
            descriptor.fragmentFunction = library.makeFunction(name: prefix)
            descriptor.colorAttachments[0].isBlendingEnabled = true
            descriptor.colorAttachments[0].sourceRGBBlendFactor = .one
            descriptor.colorAttachments[0].sourceAlphaBlendFactor = .one
            descriptor.colorAttachments[0].destinationRGBBlendFactor = .oneMinusSourceAlpha
            descriptor.colorAttachments[0].destinationAlphaBlendFactor = .oneMinusSourceAlpha
        } else {
            descriptor.vertexFunction = library.makeFunction(name: "motionVertex")
            descriptor.fragmentFunction = library.makeFunction(name: "motionWave")
        }
        guard let pipeline = try? device.makeRenderPipelineState(descriptor: descriptor) else { return nil }
        self.pipeline = pipeline
        self.scene = scene
        self.queue = queue
        self.old = old
        self.new = new
        strips = scene.lines.withUnsafeBytes { bytes in
            guard bytes.count > 0, let base = bytes.baseAddress else { return nil }
            return device.makeBuffer(bytes: base, length: bytes.count, options: .storageModeShared)
        }
        if !scene.lines.isEmpty && strips == nil { return nil }
        command.commit()
    }

    func draw(progress: Double, into texture: any MTLTexture) -> (any MTLCommandBuffer)? {
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = texture
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].clearColor = MTLClearColorMake(0, 0, 0, 0)
        pass.colorAttachments[0].storeAction = .store
        guard let command = queue.makeCommandBuffer(), let encoder = command.makeRenderCommandEncoder(descriptor: pass) else { return nil }
        encoder.setRenderPipelineState(pipeline)
        encoder.setFragmentTexture(old, index: 0)
        encoder.setFragmentTexture(new, index: 1)
        scene.uniforms(progress: progress).withUnsafeBytes { bytes in
            if let base = bytes.baseAddress {
                encoder.setFragmentBytes(base, length: bytes.count, index: 0)
                encoder.setVertexBytes(base, length: bytes.count, index: 0)
            }
        }
        if let strips {
            encoder.setVertexBuffer(strips, offset: 0, index: 1)
            encoder.setFragmentBuffer(strips, offset: 0, index: 1)
        }
        if scene.style == .blueprint {
            scene.blueprintClocks(progress: progress).withUnsafeBytes { bytes in
                if let base = bytes.baseAddress { encoder.setVertexBytes(base, length: bytes.count, index: 2) }
            }
            encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: scene.lines.count + 1)
        } else if scene.style == .ink {
            encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: scene.lines.count)
        } else {
            encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        }
        encoder.endEncoding()
        return command
    }
}

enum MotionFrameOutcome: Sendable {
    case rendered
    case dropped
    case failed
}

/// Only the serial render queue accesses `program` and calls `nextDrawable`. The layer is
/// configured once on the main actor before this object is published. No waits on the UI thread.
final class MotionMetalWorker: @unchecked Sendable {
    private let queue = DispatchQueue(label: "NotesUI.Format", qos: .userInteractive)
    private let lock = NSLock()
    private var inFlight = false
    private let layer: CAMetalLayer
    private var program: MotionMetalProgram?

    @MainActor init(layer: CAMetalLayer, scene: MotionScene, source: MotionCapture, target: MotionCapture) {
        self.layer = layer
        let device = layer.device
        queue.async { [weak self] in
            guard let self, let device else { return }
            self.program = MotionMetalProgram(device: device, scene: scene, source: source, target: target)
        }
    }

    private func beginFlight() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if inFlight { return false }
        inFlight = true
        return true
    }

    private func finishFlight() {
        lock.lock()
        inFlight = false
        lock.unlock()
    }

    func submit(progress: Double, completion: @escaping @MainActor @Sendable (MotionFrameOutcome) -> Void) {
        // Drop work rather than enqueue old display ticks behind a blocked drawable.
        guard beginFlight() else { return }
        queue.async { [weak self] in
            guard let self else { return }
            autoreleasepool {
                guard let program = self.program else {
                    self.finishFlight()
                    Task { @MainActor in completion(.failed) }
                    return
                }
                guard let drawable = self.layer.nextDrawable() else {
                    self.finishFlight()
                    Task { @MainActor in completion(.dropped) }
                    return
                }
                guard let command = program.draw(progress: progress, into: drawable.texture) else {
                    self.finishFlight()
                    Task { @MainActor in completion(.failed) }
                    return
                }
                command.addCompletedHandler { [weak self] buffer in
                    let outcome: MotionFrameOutcome = buffer.status == .completed ? .rendered : .failed
                    self?.finishFlight()
                    Task { @MainActor in completion(outcome) }
                }
                command.present(drawable)
                command.commit()
            }
        }
    }
}
#endif
