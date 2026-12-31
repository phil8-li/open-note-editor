import Foundation

/// Canonical native Auto Format transition styles, matching the web public API.
/// `siriWave` is the default; unknown or legacy names (`"siri"`, `"waves"`) map to `.siriWave`.
public enum NoteFormatTransitionStyle: String, CaseIterable, Codable, Hashable, Sendable {
    case siriWave = "siri-wave"
    case blueprint = "blueprint"
    case ink = "ink"

    public static let `default`: Self = .siriWave

    /// Parses a web or serialized style string, mapping legacy aliases and unknown values to `.siriWave`.
    public init(parsing raw: String?) {
        switch raw {
        case "blueprint": self = .blueprint
        case "ink": self = .ink
        default: self = .siriWave
        }
    }

    public func durationMs(direction: NoteFormatTransitionDirection = .rawToFormatted) -> Double {
        switch (self, direction) {
        case (.siriWave, .rawToFormatted): NoteMotionSpec.siriWaveSpecDurationMs
        case (.siriWave, .formattedToRaw): NoteMotionSpec.siriWaveSpecReverseDurationMs
        case (.blueprint, .rawToFormatted): NoteMotionSpec.blueprintSpecDurationMs
        case (.blueprint, .formattedToRaw): NoteMotionSpec.blueprintSpecReverseDurationMs
        case (.ink, .rawToFormatted): NoteMotionSpec.inkDurationMs
        case (.ink, .formattedToRaw): NoteMotionSpec.inkReverseDurationMs
        }
    }

    public var reducedMotionMs: Double {
        switch self {
        case .siriWave: NoteMotionSpec.siriWaveSpecReducedMotionMs
        case .blueprint: NoteMotionSpec.blueprintSpecReducedMotionMs
        case .ink: NoteMotionSpec.inkReducedMotionMs
        }
    }

    public var firstFrameSkipMs: Double { NoteMotionSpec.motionFirstFrameSkipMs }
}

public enum NoteFormatTransitionDirection: String, Equatable, Hashable, Sendable {
    case rawToFormatted = "raw-to-formatted"
    case formattedToRaw = "formatted-to-raw"
}

public enum NoteMotionTheme: String, Equatable, Hashable, Sendable {
    case light
    case dark
}

public struct NoteMotionPoint: Equatable, Hashable, Sendable {
    public var x: Double
    public var y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }
}

public struct NoteMotionRect: Equatable, Hashable, Sendable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }
}

public enum NoteMotionCoordinateSpace: String, Equatable, Hashable, Sendable {
    case viewport
    case stage
}

/// Origin of the transition (pressed control, or top-centre of changed text for menu/keyboard triggers).
public struct NoteMotionOrigin: Equatable, Hashable, Sendable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double
    public var coordinateSpace: NoteMotionCoordinateSpace

    public init(
        x: Double,
        y: Double,
        width: Double = 0,
        height: Double = 0,
        coordinateSpace: NoteMotionCoordinateSpace = .viewport
    ) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
        self.coordinateSpace = coordinateSpace
    }

    /// Resolves the origin center into stage-local coordinates.
    public func resolve(stageOrigin: NoteMotionPoint) -> NoteMotionPoint {
        let cx = x + width * 0.5
        let cy = y + height * 0.5
        switch coordinateSpace {
        case .stage: return NoteMotionPoint(x: cx, y: cy)
        case .viewport: return NoteMotionPoint(x: cx - stageOrigin.x, y: cy - stageOrigin.y)
        }
    }

    /// Default origin when triggered from a menu or keyboard shortcut: top-centre of changed content.
    public static func topCenter(of content: NoteMotionRect, isRTL: Bool = false) -> NoteMotionOrigin {
        let x = isRTL ? content.x + content.width : content.x + content.width * 0.5
        return NoteMotionOrigin(x: x, y: content.y - 24.0, coordinateSpace: .stage)
    }
}

/// Shared scalar math helpers matching `src/motion-reference.ts`.
public enum NoteMotionMath {
    @inline(__always)
    public static func clamp(_ v: Double, _ lo: Double, _ hi: Double) -> Double {
        v < lo ? lo : (v > hi ? hi : v)
    }

    @inline(__always)
    public static func clamp01(_ v: Double) -> Double {
        if !v.isFinite || v <= 0.0 { return 0.0 }
        return v >= 1.0 ? 1.0 : v
    }

    @inline(__always)
    public static func lerp(_ a: Double, _ b: Double, _ t: Double) -> Double {
        a + (b - a) * t
    }

    @inline(__always)
    public static func span(_ t: Double, _ start: Double, _ end: Double) -> Double {
        if end <= start { return t >= end ? 1.0 : 0.0 }
        return clamp01((t - start) / (end - start))
    }

    @inline(__always)
    public static func smoothstep(_ edge0: Double, _ edge1: Double, _ x: Double) -> Double {
        let denom = edge1 - edge0
        if abs(denom) < 1e-12 { return x < edge0 ? 0.0 : 1.0 }
        let t = clamp01((x - edge0) / denom)
        return t * t * (3.0 - 2.0 * t)
    }

    @inline(__always)
    public static func fract(_ x: Double) -> Double {
        x - Foundation.floor(x)
    }

    @inline(__always)
    public static func easeInOutSine(_ x: Double) -> Double {
        0.5 - 0.5 * Foundation.cos(.pi * clamp01(x))
    }

    public static func shouldSkipFirstFrame(elapsedMs: Double) -> Bool {
        !elapsedMs.isFinite || elapsedMs >= NoteMotionSpec.motionFirstFrameSkipMs
    }

    public static func pressRiseProgress(elapsedMs: Double) -> Double {
        guard elapsedMs.isFinite, elapsedMs > 0 else { return 0 }
        return smoothstep(0, NoteMotionSpec.motionPressRiseMs, elapsedMs)
    }

    public static func srgbToLinear(_ c: Double) -> Double {
        let x = clamp01(c)
        return x <= 0.04045 ? x / 12.92 : Foundation.pow((x + 0.055) / 1.055, 2.4)
    }

    public static func linearToSrgb(_ c: Double) -> Double {
        let x = clamp01(c)
        return x <= 0.0031308 ? 12.92 * x : 1.055 * Foundation.pow(x, 1.0 / 2.4) - 0.055
    }

    public static func srgbToOklab(_ rgb: NoteMotionSpec.RGB) -> NoteMotionSpec.RGB {
        let r = srgbToLinear(rgb.r)
        let g = srgbToLinear(rgb.g)
        let b = srgbToLinear(rgb.b)
        let l = Foundation.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
        let m = Foundation.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
        let s = Foundation.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
        return NoteMotionSpec.RGB(
            0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
            1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
            0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
        )
    }

    public static func oklabToSrgb(_ lab: NoteMotionSpec.RGB) -> NoteMotionSpec.RGB {
        let l_ = lab.r + 0.3963377774 * lab.g + 0.2158037573 * lab.b
        let m_ = lab.r - 0.1055613458 * lab.g - 0.0638541728 * lab.b
        let s_ = lab.r - 0.0894841775 * lab.g - 1.291485548 * lab.b
        let l = l_ * l_ * l_
        let m = m_ * m_ * m_
        let s = s_ * s_ * s_
        return NoteMotionSpec.RGB(
            linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
            linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
            linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
        )
    }
}

/// Shared integer-hash grain and bilinear value noise (bit-identical across JS, GLSL, Swift, Metal).
public enum NoteMotionNoise {
    public static func seedOffset(_ seed: UInt32) -> (x: UInt32, y: UInt32) {
        (seed & 65535, seed >> 16)
    }

    @inline(__always)
    public static func hashCell(x: Int32, y: Int32) -> UInt32 {
        let ux = UInt32(bitPattern: x)
        let uy = UInt32(bitPattern: y)
        var v = (ux &* NoteMotionSpec.motionHashMulX) ^ (uy &* NoteMotionSpec.motionHashMulY)
        v = (v ^ (v >> 16)) &* NoteMotionSpec.motionHashMix
        return (v ^ (v >> 13)) & NoteMotionSpec.motionHashMask
    }

    @inline(__always)
    public static func grain(x: Double, y: Double, offsetX: Double, offsetY: Double) -> Double {
        let cx = Int32(truncatingIfNeeded: Int64(Foundation.floor(x + offsetX)))
        let cy = Int32(truncatingIfNeeded: Int64(Foundation.floor(y + offsetY)))
        return Double(hashCell(x: cx, y: cy)) / Double(NoteMotionSpec.motionHashMask)
    }

    @inline(__always)
    public static func noise(x: Double, y: Double, offsetX: Double, offsetY: Double) -> Double {
        let bx = Foundation.floor(x)
        let by = Foundation.floor(y)
        let fx = NoteMotionMath.smoothstep(0, 1, x - bx)
        let fy = NoteMotionMath.smoothstep(0, 1, y - by)
        let a = NoteMotionMath.lerp(grain(x: bx, y: by, offsetX: offsetX, offsetY: offsetY),
                                    grain(x: bx + 1, y: by, offsetX: offsetX, offsetY: offsetY), fx)
        let c = NoteMotionMath.lerp(grain(x: bx, y: by + 1, offsetX: offsetX, offsetY: offsetY),
                                    grain(x: bx + 1, y: by + 1, offsetX: offsetX, offsetY: offsetY), fx)
        return NoteMotionMath.lerp(a, c, fy)
    }
}

/// Self-calibrating tap pressure using log-space EWMA, matching the web implementation.
/// Clean taps (`0.02 s < length < 0.80 s`) update the baseline; bounces, holds, and cancels do not.
public struct NoteMotionPressCalibration: Equatable, Hashable, Sendable {
    public var radiusMean: Double
    public var radiusSpread: Double
    public var radiusCount: Int
    public var lengthMean: Double
    public var lengthSpread: Double
    public var lengthCount: Int

    public init() {
        self.radiusMean = Foundation.log(NoteMotionSpec.pressTypicalRadiusPt)
        self.radiusSpread = NoteMotionSpec.pressRadiusSpreadInit
        self.radiusCount = 0
        self.lengthMean = Foundation.log(NoteMotionSpec.pressTypicalLengthSec)
        self.lengthSpread = NoteMotionSpec.pressLengthSpreadInit
        self.lengthCount = 0
    }

    private static func updateLogEwma(
        mean: Double,
        spread: Double,
        count: Int,
        sample: Double,
        lo: Double,
        hi: Double
    ) -> (Double, Double, Int) {
        let n = count + 1
        let a = max(1.0 / (Double(n) + NoteMotionSpec.pressEwmaAlphaOffset), NoteMotionSpec.pressEwmaAlphaMin)
        let d = sample - mean
        let variance = (1.0 - a) * (spread * spread + a * d * d)
        return (mean + a * d, NoteMotionMath.clamp(Foundation.sqrt(max(variance, 0)), lo, hi), n)
    }

    public func updating(lengthSec: Double, radiusPt: Double? = nil) -> Self {
        guard lengthSec.isFinite,
              lengthSec > NoteMotionSpec.pressCleanTapMinSec,
              lengthSec < NoteMotionSpec.pressCleanTapMaxSec else { return self }
        var next = self
        let (lm, ls, lc) = Self.updateLogEwma(
            mean: lengthMean,
            spread: lengthSpread,
            count: lengthCount,
            sample: Foundation.log(max(lengthSec, NoteMotionSpec.pressShortestSec)),
            lo: NoteMotionSpec.pressLengthSpreadMin,
            hi: NoteMotionSpec.pressLengthSpreadMax
        )
        next.lengthMean = lm
        next.lengthSpread = ls
        next.lengthCount = lc
        if let r = radiusPt, r.isFinite, r > 1.0 {
            let (rm, rs, rc) = Self.updateLogEwma(
                mean: radiusMean,
                spread: radiusSpread,
                count: radiusCount,
                sample: Foundation.log(r),
                lo: NoteMotionSpec.pressRadiusSpreadMin,
                hi: NoteMotionSpec.pressRadiusSpreadMax
            )
            next.radiusMean = rm
            next.radiusSpread = rs
            next.radiusCount = rc
        }
        return next
    }

    public func combine(lengthSec: Double, radiusPt: Double? = nil, force: Double? = nil) -> Double {
        let squash: (Double) -> Double = { 0.5 + 0.5 * Foundation.tanh(NoteMotionSpec.pressSquashGain * $0) }
        let length = lengthSec.isFinite ? max(lengthSec, NoteMotionSpec.pressShortestSec) : NoteMotionSpec.pressTypicalLengthSec
        let longScore = squash((Foundation.log(length) - lengthMean) / max(lengthSpread, 0.05))
        let bigScore: Double = if let r = radiusPt, r.isFinite, r > 1.0 {
            squash((Foundation.log(r) - radiusMean) / max(radiusSpread, 0.05))
        } else { -1 }
        let firmScore: Double = if let f = force, f.isFinite, f >= 0 {
            1.0 - Foundation.exp(-4.0 * f)
        } else { -1 }
        if firmScore >= 0 && bigScore >= 0 {
            return NoteMotionMath.clamp01(0.45 * firmScore + 0.35 * bigScore + 0.2 * longScore)
        }
        if firmScore >= 0 {
            return NoteMotionMath.clamp01(0.65 * firmScore + 0.35 * longScore)
        }
        if bigScore >= 0 {
            return NoteMotionMath.clamp01(0.6 * bigScore + 0.4 * longScore)
        }
        return NoteMotionMath.clamp01(longScore)
    }

    /// 140 ms anticipation rise curve while the Format control is held.
    public static func pressProgress(elapsedMs: Double) -> Double {
        NoteMotionMath.pressRiseProgress(elapsedMs: elapsedMs)
    }
}

/// Active press session: tracks hold duration, rises over 140 ms, learns on release, and discards on cancel.
public struct NoteMotionPressSession: Equatable, Sendable {
    public private(set) var startedAtMs: Double?
    public private(set) var lastRadiusPt: Double?
    public private(set) var lastForce: Double?

    public init() {}

    public mutating func begin(atMs: Double, radiusPt: Double? = nil, force: Double? = nil) {
        startedAtMs = atMs
        lastRadiusPt = radiusPt
        lastForce = force
    }

    public mutating func update(radiusPt: Double? = nil, force: Double? = nil) {
        if let radiusPt { lastRadiusPt = radiusPt }
        if let force { lastForce = force }
    }

    public func progress(atMs: Double) -> Double {
        guard let start = startedAtMs else { return 0 }
        return NoteMotionPressCalibration.pressProgress(elapsedMs: atMs - start)
    }

    public mutating func release(atMs: Double, calibration: inout NoteMotionPressCalibration) -> Double {
        defer { cancel() }
        guard let start = startedAtMs else { return 0.5 }
        let lengthSec = max(0, (atMs - start) / 1000.0)
        let pressure = calibration.combine(lengthSec: lengthSec, radiusPt: lastRadiusPt, force: lastForce)
        calibration = calibration.updating(lengthSec: lengthSec, radiusPt: lastRadiusPt)
        return pressure
    }

    public mutating func cancel() {
        startedAtMs = nil
        lastRadiusPt = nil
        lastForce = nil
    }
}

// MARK: - Per-style timing & curve evaluators

public enum NoteMotionInk {
    public struct LineTiming: Equatable, Sendable {
        public let startMs: Double
        public let spanMs: Double
        public let leadMs: Double

        public init(startMs: Double, spanMs: Double, leadMs: Double) {
            self.startMs = startMs
            self.spanMs = spanMs
            self.leadMs = leadMs
        }
    }

    public struct Material: Equatable, Sendable {
        public let offsetX: UInt32
        public let offsetY: UInt32
        public let headingReach: Double
        public let bodyReach: Double
        public let bend: Double
        public let particleLimit: UInt32
    }

    public static func lineTiming(distance: Double, width: Double, isHeading: Bool, isRTL: Bool) -> LineTiming {
        let spanMs = isHeading ? NoteMotionSpec.inkHeadingSpan : NoteMotionSpec.inkTextSpan
        let startMs = NoteMotionSpec.inkFirstLine + NoteMotionSpec.inkStagger * distance * (1.0 - NoteMotionSpec.inkAcceleration * (1.0 - distance))
        let lead = min(NoteMotionSpec.inkLeadMs, (spanMs * NoteMotionSpec.inkLeadPx) / max(1.0, width))
        return LineTiming(startMs: startMs, spanMs: spanMs, leadMs: isRTL ? -lead : lead)
    }

    public static func material(seed: UInt32) -> Material {
        let (ox, oy) = NoteMotionNoise.seedOffset(seed)
        return Material(
            offsetX: ox,
            offsetY: oy,
            headingReach: NoteMotionSpec.inkHeadingReach,
            bodyReach: NoteMotionSpec.inkBodyReach,
            bend: NoteMotionSpec.inkBend,
            particleLimit: NoteMotionSpec.inkParticleLimit
        )
    }

    public static func pressureGain(_ pressure: Double) -> Double {
        NoteMotionSpec.inkPressureMin + NoteMotionSpec.inkPressureGain * NoteMotionMath.clamp01(pressure)
    }

    /// Shared vertical glide curve `k = 1 - pow(1 - clamp(ms / 200, 0, 1), 3)`.
    public static func glideProgress(elapsedMs: Double) -> Double {
        let u = NoteMotionMath.clamp01(elapsedMs / NoteMotionSpec.inkGlideMs)
        return 1.0 - Foundation.pow(1.0 - u, NoteMotionSpec.inkGlidePower)
    }
}

public enum NoteMotionSiriWave {
    public struct UnitFrame: Equatable, Sendable {
        public let front: Double
        public let d: Double
        public let gate: Double
        public let lens: Double
        public let crest: Double
        public let done: Double
        public let cool: Double
        public let morph: Double
        public let dissolve: Double
        public let emerge: Double
        public let pushPx: Double
        public let blurPx: Double
        public let wake: Double
        public let glow: Double
        public let fringe: Double
    }

    private static let lightLab: [NoteMotionSpec.RGB] = NoteMotionSpec.siriWaveSpectrumLight.map(NoteMotionMath.srgbToOklab)
    private static let darkLab: [NoteMotionSpec.RGB] = NoteMotionSpec.siriWaveSpectrumDark.map(NoteMotionMath.srgbToOklab)

    public static func frontSpeed(pressure: Double) -> Double {
        NoteMotionMath.lerp(NoteMotionSpec.siriWaveSpeedMin, NoteMotionSpec.siriWaveSpeedMax, NoteMotionMath.clamp01(pressure))
    }

    public static func crestGain(pressure: Double, anticipation: Double = 0) -> Double {
        (0.85 + 0.3 * NoteMotionMath.clamp01(pressure)) * (1.0 + 0.12 * NoteMotionMath.clamp01(anticipation))
    }

    public static func front(at t: Double, speed: Double = 1) -> Double {
        let k = max(0.1, speed)
        let u = NoteMotionMath.clamp01(((NoteMotionMath.clamp01(t) - NoteMotionSpec.siriWaveFrontDelay) * k) / NoteMotionSpec.siriWaveFrontSpan)
        let eased = (1.0 - NoteMotionSpec.siriWaveFrontEase) * u + NoteMotionSpec.siriWaveFrontEase * NoteMotionMath.easeInOutSine(u)
        return NoteMotionSpec.siriWaveFrontStart + NoteMotionSpec.siriWaveFrontRange * eased
    }

    public static func spectrum(theme: NoteMotionTheme, phase u: Double) -> NoteMotionSpec.RGB {
        let stops = theme == .dark ? darkLab : lightLab
        let x = NoteMotionMath.fract(u) * 6.0
        let i = Int(Foundation.floor(x)) % 6
        let j = i >= 5 ? 0 : i + 1
        var f = NoteMotionMath.fract(x)
        f = f * f * (3.0 - 2.0 * f)
        return NoteMotionMath.oklabToSrgb(NoteMotionSpec.RGB(
            NoteMotionMath.lerp(stops[i].r, stops[j].r, f),
            NoteMotionMath.lerp(stops[i].g, stops[j].g, f),
            NoteMotionMath.lerp(stops[i].b, stops[j].b, f)
        ))
    }

    public static func unitFrame(
        waveS: Double,
        at t: Double,
        speed: Double = 1,
        gain: Double = 1,
        crestWidth: Double = NoteMotionSpec.siriWaveCrestWidth
    ) -> UnitFrame {
        let cw = NoteMotionMath.clamp(crestWidth, 0.02, 0.3)
        let s = NoteMotionMath.clamp01(waveS)
        let tt = NoteMotionMath.clamp01(t)
        let f = front(at: tt, speed: speed)
        let d = s - f
        let x = -d
        let gate = NoteMotionMath.smoothstep(NoteMotionSpec.siriWaveGateOpen, NoteMotionSpec.siriWaveGateFull, tt)
            * (1.0 - NoteMotionMath.smoothstep(NoteMotionSpec.siriWaveGateFade, NoteMotionSpec.siriWaveGateClosed, tt))
        let lw = cw * (d >= 0 ? NoteMotionSpec.siriWaveLeadFactor : NoteMotionSpec.siriWaveTrailFactor)
        let lens = Foundation.exp(-(d * d) / (lw * lw)) * gate
        let crest = Foundation.exp(-(d * d) / (cw * cw)) * gate
        let done = NoteMotionMath.smoothstep(NoteMotionSpec.siriWaveDoneStart, NoteMotionSpec.siriWaveHandoffStart, tt)
        let cool = 1.0 - NoteMotionMath.smoothstep(NoteMotionSpec.siriWaveCoolStart, NoteMotionSpec.siriWaveCoolEnd, tt)
        let morph = max(NoteMotionMath.smoothstep(-cw, cw, x), done)
        let dissolve = min(1.0 - NoteMotionMath.smoothstep(-cw, cw * NoteMotionSpec.siriWaveGlideMin, x), 1.0 - done)
        let emerge = max(NoteMotionMath.smoothstep(-cw * NoteMotionSpec.siriWaveGlideMin, cw, x), done)
        let rise = max(NoteMotionMath.smoothstep(-cw * NoteMotionSpec.siriWaveGlideMin, cw * NoteMotionSpec.siriWaveGlideMax, x), done)
        var pushPx = NoteMotionSpec.siriWavePushPx * (1.0 - rise)
        if pushPx < 0.01 { pushPx = 0 }
        let blurDenom = cw * 0.9
        var blurPx = NoteMotionSpec.siriWaveBlurPx * Foundation.exp(-(d * d) / (blurDenom * blurDenom)) * gate
        if blurPx < 0.02 { blurPx = 0 }
        var wake = emerge * (NoteMotionSpec.siriWaveWakeLead + (1.0 - NoteMotionSpec.siriWaveWakeLead) * Foundation.exp(-max(0, x) / NoteMotionSpec.siriWaveWakeLength)) * cool
        if wake < 0.004 { wake = 0 }
        let band = NoteMotionSpec.siriWaveGlowFrom + (NoteMotionSpec.siriWaveGlowTo - NoteMotionSpec.siriWaveGlowFrom)
            * NoteMotionMath.easeInOutSine(tt / NoteMotionSpec.siriWaveGlowSpan)
        let glowRise = NoteMotionMath.smoothstep(-0.1, 0.25, band - s)
        let gd = (s - band) / NoteMotionSpec.siriWaveGlowWidth
        let glowGate = NoteMotionMath.smoothstep(0, 0.03, tt)
        var glow = min(1.0, NoteMotionSpec.siriWaveGlowRest * glowRise + Foundation.exp(-(gd * gd)) * NoteMotionSpec.siriWaveGlowPeak) * glowGate * cool
        if glow < 0.004 { glow = 0 }
        let fringeDenom = cw * 0.7
        let rawFringe = Foundation.exp(-(d * d) / (fringeDenom * fringeDenom)) * gate * min(gain, 1.2)
        return UnitFrame(
            front: f, d: d, gate: gate, lens: lens, crest: crest, done: done, cool: cool,
            morph: morph, dissolve: dissolve, emerge: emerge, pushPx: pushPx, blurPx: blurPx,
            wake: wake, glow: glow, fringe: rawFringe < 0.03 ? 0 : rawFringe
        )
    }
}

public enum NoteMotionBlueprint {
    public struct LineState: Equatable, Sendable {
        public let sourceOpacity: Double
        public let reveal: Double
        public let revealOpacity: Double
        public let wireOpacity: Double
        public let outlineOpacity: Double
        public let tint: Double
    }

    public static func cubicBezier(t: Double, x1: Double, y1: Double, x2: Double, y2: Double) -> Double {
        if !(t > 0) { return 0 }
        if t >= 1 { return 1 }
        let cx = 3.0 * x1
        let bx = 3.0 * (x2 - x1) - cx
        let ax = 1.0 - cx - bx
        let cy = 3.0 * y1
        let by = 3.0 * (y2 - y1) - cy
        let ay = 1.0 - cy - by
        let sampleX: (Double) -> Double = { ((ax * $0 + bx) * $0 + cx) * $0 }
        let sampleY: (Double) -> Double = { ((ay * $0 + by) * $0 + cy) * $0 }
        let slopeX: (Double) -> Double = { (3.0 * ax * $0 + 2.0 * bx) * $0 + cx }
        var s = t
        for _ in 0..<8 {
            let err = sampleX(s) - t
            if abs(err) < 1e-6 { return sampleY(s) }
            let sl = slopeX(s)
            if abs(sl) < 1e-6 { break }
            s -= err / sl
            if s < 0 || s > 1 { break }
        }
        var lo = 0.0
        var hi = 1.0
        s = t
        for _ in 0..<40 {
            let x = sampleX(s)
            if abs(x - t) < 1e-6 { break }
            if x < t { lo = s } else { hi = s }
            s = (lo + hi) * 0.5
        }
        return sampleY(s)
    }

    public static func lineState(at t: Double, normY: Double, isPromotedHeading: Bool) -> LineState {
        let f = NoteMotionMath.clamp01(t)
        let e = NoteMotionSpec.blueprintEaseReveal
        let easeReveal: (Double) -> Double = { cubicBezier(t: $0, x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2) }
        let sourceFade = Foundation.pow(NoteMotionMath.span(f, NoteMotionSpec.blueprintSourceFadeStart, NoteMotionSpec.blueprintSourceFadeEnd),
                                        NoteMotionSpec.blueprintSourceFadePower)
        let sourceOpacity = 1.0 - sourceFade
        let reveal = easeReveal(NoteMotionMath.span(f, NoteMotionSpec.blueprintRevealStart, NoteMotionSpec.blueprintSettled))
        let revealOpacity = f < NoteMotionSpec.blueprintRevealStart ? 0.0
            : easeReveal(NoteMotionMath.span(f, NoteMotionSpec.blueprintRevealStart, NoteMotionSpec.blueprintRevealStart + 0.05))
        let wireResolveStart = NoteMotionSpec.blueprintWireResolveBase + normY * NoteMotionSpec.blueprintWireResolveStagger
        let wireFadeIn = easeReveal(NoteMotionMath.span(f, 0, 0.22))
        let wireFadeOut = 1.0 - easeReveal(NoteMotionMath.span(f, wireResolveStart, wireResolveStart + NoteMotionSpec.blueprintWireResolveSpan))
        let outlineResolveStart = NoteMotionSpec.blueprintOutlineResolveBase + normY * NoteMotionSpec.blueprintOutlineResolveStagger
        let outlineStart = NoteMotionSpec.blueprintOutlineStartBase + normY * NoteMotionSpec.blueprintOutlineStartStagger
        let outlineOpacity: Double = isPromotedHeading
            ? easeReveal(NoteMotionMath.span(f, outlineStart, outlineStart + NoteMotionSpec.blueprintOutlineFadeInSpan))
                * (1.0 - easeReveal(NoteMotionMath.span(f, outlineResolveStart, outlineResolveStart + NoteMotionSpec.blueprintOutlineResolveSpan))) * 0.92
            : 0.0
        let tint = f < NoteMotionSpec.blueprintRevealStart ? 0.0
            : (1.0 - easeReveal(NoteMotionMath.span(f, NoteMotionSpec.blueprintRevealStart + 0.02, NoteMotionSpec.blueprintSettled))) * NoteMotionSpec.blueprintTintPeak
        return LineState(
            sourceOpacity: sourceOpacity,
            reveal: reveal,
            revealOpacity: revealOpacity,
            wireOpacity: wireFadeIn * wireFadeOut * 0.86,
            outlineOpacity: outlineOpacity,
            tint: tint
        )
    }
}

// MARK: - CPU Pixel-Shader Reference (matching GLSL / Metal 1:1)

/// Exact CPU pixel-shader evaluators used for cross-platform picture parity tests (no GPU required).
public enum NoteMotionShaderReference {
    public struct ImageBuffer: Equatable, Sendable {
        public let width: Int
        public let height: Int
        /// Premultiplied-alpha RGBA bytes, row-major top-to-bottom.
        public let data: [UInt8]

        public init(width: Int, height: Int, data: [UInt8]) {
            self.width = width
            self.height = height
            self.data = data
        }

        @inline(__always)
        public func sampleBilinear(u: Double, v: Double) -> (Double, Double, Double, Double) {
            let cu = NoteMotionMath.clamp01(u)
            let cv = NoteMotionMath.clamp01(v)
            let fx = cu * Double(width) - 0.5
            let fy = cv * Double(height) - 0.5
            let x0 = max(0, min(width - 1, Int(Foundation.floor(fx))))
            let y0 = max(0, min(height - 1, Int(Foundation.floor(fy))))
            let x1 = max(0, min(width - 1, x0 + 1))
            let y1 = max(0, min(height - 1, y0 + 1))
            let tx = NoteMotionMath.clamp01(fx - Double(x0))
            let ty = NoteMotionMath.clamp01(fy - Double(y0))
            let i00 = (y0 * width + x0) * 4
            let i10 = (y0 * width + x1) * 4
            let i01 = (y1 * width + x0) * 4
            let i11 = (y1 * width + x1) * 4
            let w00 = (1.0 - tx) * (1.0 - ty)
            let w10 = tx * (1.0 - ty)
            let w01 = (1.0 - tx) * ty
            let w11 = tx * ty
            return (
                (Double(data[i00]) * w00 + Double(data[i10]) * w10 + Double(data[i01]) * w01 + Double(data[i11]) * w11) / 255.0,
                (Double(data[i00 + 1]) * w00 + Double(data[i10 + 1]) * w10 + Double(data[i01 + 1]) * w01 + Double(data[i11 + 1]) * w11) / 255.0,
                (Double(data[i00 + 2]) * w00 + Double(data[i10 + 2]) * w10 + Double(data[i01 + 2]) * w01 + Double(data[i11 + 2]) * w11) / 255.0,
                (Double(data[i00 + 3]) * w00 + Double(data[i10 + 3]) * w10 + Double(data[i01 + 3]) * w01 + Double(data[i11 + 3]) * w11) / 255.0
            )
        }

        @inline(__always)
        public func sampleAlpha(u: Double, v: Double) -> Double {
            sampleBilinear(u: u, v: v).3
        }
    }

    public struct InkLineBand: Codable, Equatable, Sendable {
        public let bandX, bandY, bandW, bandH: Double
        public let destX, destY, destW, destH: Double
        public let startMs, spanMs, amount, leadMs: Double
        public let bulletX, bulletY: Double
        public let hasBullet: Bool
        public let holdMs: Double

        public init(
            bandX: Double, bandY: Double, bandW: Double, bandH: Double,
            destX: Double, destY: Double, destW: Double, destH: Double,
            startMs: Double, spanMs: Double, amount: Double, leadMs: Double,
            bulletX: Double, bulletY: Double, hasBullet: Bool, holdMs: Double
        ) {
            self.bandX = bandX; self.bandY = bandY; self.bandW = bandW; self.bandH = bandH
            self.destX = destX; self.destY = destY; self.destW = destW; self.destH = destH
            self.startMs = startMs; self.spanMs = spanMs; self.amount = amount; self.leadMs = leadMs
            self.bulletX = bulletX; self.bulletY = bulletY; self.hasBullet = hasBullet; self.holdMs = holdMs
        }
    }

    public struct BlueprintLineBand: Codable, Equatable, Sendable {
        public let x, y, w, h, normY: Double
        public let isPromotedHeading: Bool

        public init(x: Double, y: Double, w: Double, h: Double, normY: Double, isPromotedHeading: Bool) {
            self.x = x; self.y = y; self.w = w; self.h = h; self.normY = normY; self.isPromotedHeading = isPromotedHeading
        }
    }

    @inline(__always)
    private static func toByte(_ v: Double) -> UInt8 {
        UInt8(Foundation.round(NoteMotionMath.clamp01(v) * 255.0))
    }

    public static func renderInk(
        before: ImageBuffer,
        after: ImageBuffer,
        frameX: Double,
        frameY: Double,
        scale: Double,
        timeMs: Double,
        seed: UInt32,
        theme: NoteMotionTheme,
        inkRGB: NoteMotionSpec.RGB,
        gain: Double,
        lines: [InkLineBand]
    ) -> ImageBuffer {
        let width = after.width
        let height = after.height
        let frameW = Double(width) / scale
        let frameH = Double(height) / scale
        var out = [UInt8](repeating: 0, count: width * height * 4)
        let offset = NoteMotionNoise.seedOffset(seed)
        let ox = Double(offset.x)
        let oy = Double(offset.y)
        let darkness = theme == .dark ? 1.0 : 0.0

        for line in lines {
            let ix0 = max(0, Int(Foundation.floor((line.bandX - frameX) * scale)))
            let iy0 = max(0, Int(Foundation.floor((line.bandY - frameY) * scale)))
            let ix1 = min(width, Int(Foundation.ceil((line.bandX + line.bandW - frameX) * scale)))
            let iy1 = min(height, Int(Foundation.ceil((line.bandY + line.bandH - frameY) * scale)))
            let heading = line.amount == 1.0
            for iy in iy0..<iy1 {
                let pageY = frameY + (Double(iy) + 0.5) / scale
                let localY = pageY - line.destY
                let uvY = pageY - frameY
                for ix in ix0..<ix1 {
                    let pageX = frameX + (Double(ix) + 0.5) / scale
                    let localX = pageX - line.destX
                    let uvX = pageX - frameX
                    let dist = line.leadMs < 0 ? line.destW - localX : localX
                    let x = NoteMotionMath.clamp01(dist / line.destW)
                    let sweep = timeMs - line.startMs - x * line.spanMs
                    var a: Double
                    if sweep < NoteMotionSpec.inkSweepBeforeMs {
                        a = before.sampleAlpha(u: uvX / frameW, v: uvY / frameH)
                    } else if sweep > NoteMotionSpec.inkSweepAfterMs {
                        a = after.sampleAlpha(u: uvX / frameW, v: uvY / frameH)
                    } else {
                        let drop = line.hasBullet && localX < -1.0
                        let amount = drop ? NoteMotionSpec.inkDropAmount : line.amount
                        let f = NoteMotionNoise.grain(x: pageX * NoteMotionSpec.inkGrainScaleX, y: pageY * NoteMotionSpec.inkGrainScaleY, offsetX: ox, offsetY: oy)
                        let pool = NoteMotionNoise.noise(x: pageX * NoteMotionSpec.inkPoolScaleX, y: pageY * NoteMotionSpec.inkPoolScaleY, offsetX: ox, offsetY: oy)
                        let ripple = NoteMotionNoise.noise(x: pageX * NoteMotionSpec.inkRippleScale, y: pageY * NoteMotionSpec.inkRippleScale, offsetX: ox, offsetY: oy) - 0.5
                        let age = sweep - (NoteMotionSpec.inkRippleAmp * ripple + NoteMotionSpec.inkPoolAmp * (pool - 0.5))
                        let lift = NoteMotionMath.smoothstep(NoteMotionSpec.inkLiftInStart, NoteMotionSpec.inkLiftInEnd, age)
                            * (1.0 - NoteMotionMath.smoothstep(NoteMotionSpec.inkLiftOutStart, NoteMotionSpec.inkLiftOutEnd, age))
                        let wet = NoteMotionMath.smoothstep(NoteMotionSpec.inkWetInStart, NoteMotionSpec.inkWetInEnd, age)
                            * (1.0 - NoteMotionMath.smoothstep(NoteMotionSpec.inkWetOutStart, NoteMotionSpec.inkWetOutEnd, age))
                        let dy = NoteMotionSpec.inkBend * amount * gain * (wet - NoteMotionSpec.inkLiftBendRatio * lift)
                        var oldInk = before.sampleAlpha(u: uvX / frameW, v: (uvY + dy) / frameH)
                        let dry = NoteMotionMath.smoothstep(
                            NoteMotionSpec.inkDryEdge0,
                            NoteMotionSpec.inkDryEdge1,
                            NoteMotionSpec.inkDryGrainWeight * NoteMotionNoise.grain(x: pageX * NoteMotionSpec.inkDryGrainScaleX, y: pageY * NoteMotionSpec.inkDryGrainScaleY, offsetX: ox, offsetY: oy)
                                + NoteMotionSpec.inkDryFineWeight * f
                        )
                        oldInk *= 1.0 - lift * amount * (NoteMotionSpec.inkDryBase + NoteMotionSpec.inkDryGain * dry)
                        let px = uvX
                        let py = uvY + dy
                        let c = after.sampleAlpha(u: px / frameW, v: py / frameH)
                        let pinch = 1.0 - NoteMotionMath.smoothstep(NoteMotionSpec.inkPinchStart, NoteMotionSpec.inkPinchEnd, age)
                        let reach = (heading ? NoteMotionSpec.inkHeadingReach : NoteMotionSpec.inkBodyReach)
                            * NoteMotionMath.lerp(NoteMotionSpec.inkReachMin, NoteMotionSpec.inkReachMax,
                                                  NoteMotionSpec.inkReachFineWeight * f + NoteMotionSpec.inkReachPoolWeight * pool)
                            * NoteMotionMath.lerp(1.0, NoteMotionSpec.inkReachDarkScale, darkness)
                        let r = NoteMotionMath.lerp(reach, heading ? NoteMotionSpec.inkPinchHeadingRadius : NoteMotionSpec.inkPinchBodyRadius, pinch)
                        let t0 = after.sampleAlpha(u: (px + r) / frameW, v: py / frameH)
                        let t1 = after.sampleAlpha(u: (px - r) / frameW, v: py / frameH)
                        let t2 = after.sampleAlpha(u: px / frameW, v: (py + r) / frameH)
                        let t3 = after.sampleAlpha(u: px / frameW, v: (py - r) / frameH)
                        let inner = min(min(t0, t1), min(t2, t3))
                        let outer = max(max(t0, t1), max(t2, t3))
                        let core = NoteMotionMath.lerp(c, inner, pinch * amount * NoteMotionSpec.inkPinchStrength)
                        let ring = (outer - c) * NoteMotionMath.lerp(NoteMotionSpec.inkRingMin, NoteMotionSpec.inkRingMax, pool) * wet * amount * gain
                        let fresh = core * (1.0 - wet * amount * (NoteMotionSpec.inkInteriorLightenBase + NoteMotionSpec.inkInteriorLightenDry * dry)) + ring
                        let cross = age + NoteMotionSpec.inkCrossGrainAmp * (f - 0.5)
                        let hold = line.holdMs
                        a = oldInk * (1.0 - NoteMotionMath.smoothstep(-NoteMotionSpec.inkCrossEdgeMs, hold, cross))
                            + fresh * NoteMotionMath.smoothstep(-hold, NoteMotionSpec.inkCrossEdgeMs, cross)
                        if hold == NoteMotionSpec.inkHoldSameMs { a = c + ring }
                        if drop {
                            let d = Foundation.hypot(pageX - line.bulletX, pageY - line.bulletY)
                            let ball = (1.0 - NoteMotionMath.smoothstep(NoteMotionSpec.inkDropRadiusInner, NoteMotionSpec.inkDropRadiusOuter, d))
                                * NoteMotionMath.smoothstep(NoteMotionSpec.inkDropInStart, NoteMotionSpec.inkDropInEnd, age)
                                * (1.0 - NoteMotionMath.smoothstep(NoteMotionSpec.inkDropOutStart, NoteMotionSpec.inkDropOutEnd, age))
                            a = max(a, ball)
                        }
                        if heading && localX >= 0.0 && localX < line.destW {
                            let absLead = abs(line.leadMs)
                            let hair = NoteMotionMath.smoothstep(-absLead, 1.0 - absLead, sweep)
                                * (1.0 - NoteMotionMath.smoothstep(NoteMotionSpec.inkHairOutStart, NoteMotionSpec.inkHairOutEnd, sweep))
                            let edge = 1.0 - NoteMotionMath.smoothstep(NoteMotionSpec.inkHairEdgeInner, NoteMotionSpec.inkHairEdgeOuter, abs(line.destH - 0.5 - localY))
                            a = max(a, hair * edge * (NoteMotionSpec.inkHairAlphaBase + NoteMotionSpec.inkHairAlphaGrain * f))
                        }
                    }
                    a = NoteMotionMath.clamp01(a)
                    let idx = (iy * width + ix) * 4
                    out[idx] = toByte(inkRGB.r * a)
                    out[idx + 1] = toByte(inkRGB.g * a)
                    out[idx + 2] = toByte(inkRGB.b * a)
                    out[idx + 3] = toByte(a)
                }
            }
        }
        return ImageBuffer(width: width, height: height, data: out)
    }

    private static let dispersion: [(Double, Double, Double)] = [
        (0.571, 0.0, 0.0),
        (0.343, 0.206, 0.0),
        (0.086, 0.588, 0.086),
        (0.0, 0.206, 0.343),
        (0.0, 0.0, 0.571),
    ]

    public static func renderSiriWave(
        before: ImageBuffer,
        after: ImageBuffer,
        scale: Double,
        t: Double,
        theme: NoteMotionTheme,
        originX: Double,
        originY: Double,
        eMin: Double,
        eRange: Double,
        crestWidth: Double,
        gain: Double,
        speed: Double
    ) -> ImageBuffer {
        let width = after.width
        let height = after.height
        let sizeX = Double(width) / scale
        let sizeY = Double(height) / scale
        var out = [UInt8](repeating: 0, count: width * height * 4)
        let tt = NoteMotionMath.clamp01(t)
        let uFront = NoteMotionSiriWave.front(at: tt, speed: speed)
        let uGate = NoteMotionMath.smoothstep(NoteMotionSpec.siriWaveGateOpen, NoteMotionSpec.siriWaveGateFull, tt)
            * (1.0 - NoteMotionMath.smoothstep(NoteMotionSpec.siriWaveGateFade, NoteMotionSpec.siriWaveGateClosed, tt))
        let uGlowBand = NoteMotionSpec.siriWaveGlowFrom + (NoteMotionSpec.siriWaveGlowTo - NoteMotionSpec.siriWaveGlowFrom)
            * NoteMotionMath.easeInOutSine(tt / NoteMotionSpec.siriWaveGlowSpan)
        let uGlowGate = NoteMotionMath.smoothstep(0, 0.03, tt)
        let uCool = 1.0 - NoteMotionMath.smoothstep(NoteMotionSpec.siriWaveCoolStart, NoteMotionSpec.siriWaveCoolEnd, tt)
        let uDone = NoteMotionMath.smoothstep(NoteMotionSpec.siriWaveDoneStart, NoteMotionSpec.siriWaveHandoffStart, tt)
        let uDrift = tt * NoteMotionSpec.siriWaveDriftScale
        let uDark = theme == .dark ? 1.0 : 0.0
        let uSrcTint = theme == .dark ? NoteMotionSpec.siriWaveTintSrcDark : NoteMotionSpec.siriWaveTintSrcLight
        let uDstTint = theme == .dark ? NoteMotionSpec.siriWaveTintDstDark : NoteMotionSpec.siriWaveTintDstLight
        let uAmp = NoteMotionSpec.siriWaveRefractPx * min(gain, 1.25)

        func softTap(_ tex: ImageBuffer, _ px: Double, _ py: Double, _ r: Double) -> (Double, Double, Double, Double) {
            if r < 0.3 { return tex.sampleBilinear(u: px / sizeX, v: py / sizeY) }
            let k = r * 0.7071
            let c = tex.sampleBilinear(u: px / sizeX, v: py / sizeY)
            let c1 = tex.sampleBilinear(u: (px + r) / sizeX, v: py / sizeY)
            let c2 = tex.sampleBilinear(u: (px - r) / sizeX, v: py / sizeY)
            let c3 = tex.sampleBilinear(u: px / sizeX, v: (py + r) / sizeY)
            let c4 = tex.sampleBilinear(u: px / sizeX, v: (py - r) / sizeY)
            let d1 = tex.sampleBilinear(u: (px + k) / sizeX, v: (py + k) / sizeY)
            let d2 = tex.sampleBilinear(u: (px - k) / sizeX, v: (py + k) / sizeY)
            let d3 = tex.sampleBilinear(u: (px + k) / sizeX, v: (py - k) / sizeY)
            let d4 = tex.sampleBilinear(u: (px - k) / sizeX, v: (py - k) / sizeY)
            return (
                c.0 * 0.36 + (c1.0 + c2.0 + c3.0 + c4.0) * 0.12 + (d1.0 + d2.0 + d3.0 + d4.0) * 0.04,
                c.1 * 0.36 + (c1.1 + c2.1 + c3.1 + c4.1) * 0.12 + (d1.1 + d2.1 + d3.1 + d4.1) * 0.04,
                c.2 * 0.36 + (c1.2 + c2.2 + c3.2 + c4.2) * 0.12 + (d1.2 + d2.2 + d3.2 + d4.2) * 0.04,
                c.3 * 0.36 + (c1.3 + c2.3 + c3.3 + c4.3) * 0.12 + (d1.3 + d2.3 + d3.3 + d4.3) * 0.04
            )
        }

        func refracted(_ tex: ImageBuffer, _ px: Double, _ py: Double, _ sx: Double, _ sy: Double, _ r: Double) -> (Double, Double, Double, Double) {
            let s2 = sx * sx + sy * sy
            if s2 < 0.0625 && r < 0.3 { return tex.sampleBilinear(u: px / sizeX, v: py / sizeY) }
            if s2 < 0.0625 { return softTap(tex, px, py, r) }
            var rr = 0.0, gg = 0.0, bb = 0.0, ar = 0.0, ag = 0.0, ab = 0.0
            for i in 0..<5 {
                let f = Double(i) * 0.5 - 1.0
                let c = softTap(tex, px + sx * f, py + sy * f, r)
                let w = dispersion[i]
                rr += c.0 * w.0; gg += c.1 * w.1; bb += c.2 * w.2
                ar += c.3 * w.0; ag += c.3 * w.1; ab += c.3 * w.2
            }
            return (rr, gg, bb, max(ar, max(ag, ab)))
        }

        for iy in 0..<height {
            let py = (Double(iy) + 0.5) / scale
            let relY = py - originY
            for ix in 0..<width {
                let px = (Double(ix) + 0.5) / scale
                let relX = px - originX
                let qx = relX / NoteMotionSpec.siriWaveAspect
                let qy = relY
                let e = Foundation.hypot(qx, qy)
                let s = (e - eMin) / eRange
                var nx = 0.0, ny = 1.0
                if e > 0.5 {
                    let vx = qx / NoteMotionSpec.siriWaveAspect
                    let vl = Foundation.hypot(vx, qy)
                    nx = vx / vl
                    ny = qy / vl
                }
                let d = s - uFront
                let x = -d
                let lw = crestWidth * (d >= 0 ? NoteMotionSpec.siriWaveLeadFactor : NoteMotionSpec.siriWaveTrailFactor)
                let lens = Foundation.exp(-(d * d) / (lw * lw)) * uGate
                let crest = Foundation.exp(-(d * d) / (crestWidth * crestWidth)) * uGate
                let dispX = nx * uAmp * lens
                let dispY = ny * uAmp * lens
                let splitX = dispX * NoteMotionSpec.siriWaveAberration
                let splitY = dispY * NoteMotionSpec.siriWaveAberration
                let blurR = NoteMotionSpec.siriWaveBlurPx * Foundation.exp(-(d * d) / (0.81 * crestWidth * crestWidth)) * uGate
                let m = max(NoteMotionMath.smoothstep(-crestWidth, crestWidth, x), uDone)
                let rise = max(NoteMotionMath.smoothstep(-NoteMotionSpec.siriWaveGlideMin * crestWidth, NoteMotionSpec.siriWaveGlideMax * crestWidth, x), uDone)
                let settleY = NoteMotionSpec.siriWavePushPx * (1.0 - rise)
                let dissolve = min(1.0 - NoteMotionMath.smoothstep(-crestWidth, NoteMotionSpec.siriWaveGlideMin * crestWidth, x), 1.0 - uDone)
                let emerge = max(NoteMotionMath.smoothstep(-NoteMotionSpec.siriWaveGlideMin * crestWidth, crestWidth, x), uDone)
                let src = (m < 0.999 && dissolve > 0.0005) ? refracted(before, px - dispX, py - dispY, splitX, splitY, blurR) : (0, 0, 0, 0)
                let dst = (m > 0.001 && emerge > 0.0005) ? refracted(after, px - dispX, py - dispY - settleY, splitX, splitY, blurR) : (0, 0, 0, 0)
                if max(src.3, dst.3) < 0.0019 { continue }
                let colR = src.0 * dissolve + dst.0 * emerge
                let colG = src.1 * dissolve + dst.1 * emerge
                let colB = src.2 * dissolve + dst.2 * emerge
                let colA = src.3 * dissolve + dst.3 * emerge
                if colA < 0.0019 { continue }
                let inkR = colR / colA, inkG = colG / colA, inkB = colB / colA
                let glowRise = NoteMotionMath.smoothstep(-0.1, 0.25, uGlowBand - s)
                let gd = (s - uGlowBand) / NoteMotionSpec.siriWaveGlowWidth
                let glow = min(1.0, NoteMotionSpec.siriWaveGlowRest * glowRise + Foundation.exp(-(gd * gd)) * NoteMotionSpec.siriWaveGlowPeak) * uGlowGate * uCool
                let wake = emerge * (NoteMotionSpec.siriWaveWakeLead + (1.0 - NoteMotionSpec.siriWaveWakeLead) * Foundation.exp(-max(0, x) / NoteMotionSpec.siriWaveWakeLength)) * uCool
                let wS = src.3 * dissolve
                let wD = dst.3 * emerge
                let share = wD / max(wS + wD, 1e-4)
                let tint = NoteMotionMath.clamp01(NoteMotionMath.lerp(glow * uSrcTint, wake * uDstTint, share))
                let irid = NoteMotionSiriWave.spectrum(theme: theme, phase: (px / NoteMotionSpec.siriWaveFieldPx) * 0.9 + s * 0.35 + uDrift)
                var cr = NoteMotionMath.lerp(inkR, irid.r, tint)
                var cg = NoteMotionMath.lerp(inkG, irid.g, tint)
                var cb = NoteMotionMath.lerp(inkB, irid.b, tint)
                let liftW = 0.4 * crest * uDark
                cr = NoteMotionMath.lerp(cr, 1.0, liftW)
                cg = NoteMotionMath.lerp(cg, 1.0, liftW)
                cb = NoteMotionMath.lerp(cb, 1.0, liftW)
                let idx = (iy * width + ix) * 4
                out[idx] = toByte(cr * colA)
                out[idx + 1] = toByte(cg * colA)
                out[idx + 2] = toByte(cb * colA)
                out[idx + 3] = toByte(colA)
            }
        }
        return ImageBuffer(width: width, height: height, data: out)
    }

    public static func renderBlueprint(
        before: ImageBuffer,
        after: ImageBuffer,
        scale: Double,
        t: Double,
        theme: NoteMotionTheme,
        lines: [BlueprintLineBand]
    ) -> ImageBuffer {
        let width = after.width
        let height = after.height
        let sizeX = Double(width) / scale
        let sizeY = Double(height) / scale
        var out = [UInt8](repeating: 0, count: width * height * 4)
        let bpInk = theme == .dark ? NoteMotionSpec.blueprintInkDark : NoteMotionSpec.blueprintInkLight
        let global = NoteMotionBlueprint.lineState(at: t, normY: 0.5, isPromotedHeading: false)
        let feather = sizeY * NoteMotionSpec.blueprintFeatherRatio
        let edgeY = global.reveal < 0.995 ? sizeY * (1.0 + NoteMotionSpec.blueprintFeatherRatio) * global.reveal : sizeY + feather + 1.0
        let dashOffset = -14.0 * NoteMotionMath.clamp01(t)

        for iy in 0..<height {
            let py = (Double(iy) + 0.5) / scale
            let mask = global.reveal >= 0.995 ? 1.0 : 1.0 - NoteMotionMath.smoothstep(edgeY - feather, edgeY, py)
            for ix in 0..<width {
                let px = (Double(ix) + 0.5) / scale
                let src = before.sampleBilinear(u: px / sizeX, v: py / sizeY)
                let dst = after.sampleBilinear(u: px / sizeX, v: py / sizeY)
                let sa = src.3 * global.sourceOpacity
                let da = dst.3 * global.revealOpacity * mask
                let srcTint = (1.0 - global.sourceOpacity) * 0.45
                let sr = src.3 > 1e-4 ? NoteMotionMath.lerp(src.0 / src.3, bpInk.r, srcTint) : 0
                let sg = src.3 > 1e-4 ? NoteMotionMath.lerp(src.1 / src.3, bpInk.g, srcTint) : 0
                let sb = src.3 > 1e-4 ? NoteMotionMath.lerp(src.2 / src.3, bpInk.b, srcTint) : 0
                let dr = dst.3 > 1e-4 ? NoteMotionMath.lerp(dst.0 / dst.3, bpInk.r, global.tint) : 0
                let dg = dst.3 > 1e-4 ? NoteMotionMath.lerp(dst.1 / dst.3, bpInk.g, global.tint) : 0
                let db = dst.3 > 1e-4 ? NoteMotionMath.lerp(dst.2 / dst.3, bpInk.b, global.tint) : 0
                var r = sr * sa + dr * da * (1.0 - sa)
                var g = sg * sa + dg * da * (1.0 - sa)
                var b = sb * sa + db * da * (1.0 - sa)
                var a = sa + da * (1.0 - sa)

                var wireA = 0.0
                for line in lines {
                    if px < line.x || px > line.x + line.w { continue }
                    let st = NoteMotionBlueprint.lineState(at: t, normY: line.normY, isPromotedHeading: line.isPromotedHeading)
                    if st.wireOpacity > 0.001 {
                        let midY = line.y + line.h * 0.5
                        let dy = abs(py - midY)
                        if dy <= NoteMotionSpec.blueprintWireStrokePx * 0.75 + 0.5 {
                            let phase = NoteMotionMath.fract((px - line.x - dashOffset) / NoteMotionSpec.blueprintWireDashGapPx) * NoteMotionSpec.blueprintWireDashGapPx
                            let dx = min(phase, NoteMotionSpec.blueprintWireDashGapPx - phase)
                            let dist = Foundation.hypot(dx, dy)
                            let dot = 1.0 - NoteMotionMath.smoothstep(NoteMotionSpec.blueprintWireStrokePx * 0.5 - 0.35,
                                                                      NoteMotionSpec.blueprintWireStrokePx * 0.5 + 0.35, dist)
                            wireA = max(wireA, dot * st.wireOpacity * 0.84)
                        }
                    }
                    if st.outlineOpacity > 0.001 && py >= line.y && py <= line.y + line.h {
                        let t0 = after.sampleAlpha(u: (px + 0.5) / sizeX, v: py / sizeY)
                        let t1 = after.sampleAlpha(u: (px - 0.5) / sizeX, v: py / sizeY)
                        let t2 = after.sampleAlpha(u: px / sizeX, v: (py + 0.5) / sizeY)
                        let t3 = after.sampleAlpha(u: px / sizeX, v: (py - 0.5) / sizeY)
                        let edge = max(max(t0, t1), max(t2, t3)) - min(min(t0, t1), min(t2, t3))
                        let dash = 1.0 - NoteMotionMath.smoothstep(0.17, 0.36, abs(NoteMotionMath.fract((px + py) / 3.0) - 0.5))
                        wireA = max(wireA, edge * dash * st.outlineOpacity)
                    }
                }
                if wireA > 0 {
                    r = bpInk.r * wireA + r * (1.0 - wireA)
                    g = bpInk.g * wireA + g * (1.0 - wireA)
                    b = bpInk.b * wireA + b * (1.0 - wireA)
                    a = wireA + a * (1.0 - wireA)
                }
                let idx = (iy * width + ix) * 4
                out[idx] = toByte(r)
                out[idx + 1] = toByte(g)
                out[idx + 2] = toByte(b)
                out[idx + 3] = toByte(a)
            }
        }
        return ImageBuffer(width: width, height: height, data: out)
    }
}
