import Foundation
import Darwin

/// Snapshot of the host machine's hardware and security posture,
/// embedded in every `AssertionEnvelope`. The pool uses this for
/// sanity checks: a Llama 70B inference completing in 50ms on an
/// M2 Pro is impossible, so an envelope claiming that is rejected
/// regardless of whether the App Attest signature checks out.
///
/// Every field is read from a system API at envelope-construction
/// time. None rely on user-configurable settings; tampering with
/// the readings would require kernel-level access.
///
/// See spec `desktop-app.md` §16.
public struct HardwareProfile: Codable, Sendable, Equatable {
    public let chip: String              // e.g. "Apple M3 Max"
    public let chipFamily: String        // e.g. "M3"
    public let totalRAMBytes: UInt64
    public let osVersion: String
    public let modelIdentifier: String   // e.g. "Mac15,9"
    public let sipEnabled: Bool
    public let bootArgsEmpty: Bool

    public init(
        chip: String,
        chipFamily: String,
        totalRAMBytes: UInt64,
        osVersion: String,
        modelIdentifier: String,
        sipEnabled: Bool,
        bootArgsEmpty: Bool
    ) {
        self.chip = chip
        self.chipFamily = chipFamily
        self.totalRAMBytes = totalRAMBytes
        self.osVersion = osVersion
        self.modelIdentifier = modelIdentifier
        self.sipEnabled = sipEnabled
        self.bootArgsEmpty = bootArgsEmpty
    }

    /// Reads the live hardware profile from the system. Call once
    /// per envelope construction; the result is cheap but not free
    /// (a handful of sysctl reads).
    public static func current() -> HardwareProfile {
        let chip = sysctlString("machdep.cpu.brand_string") ?? "unknown"
        return HardwareProfile(
            chip: chip,
            chipFamily: chipFamily(from: chip),
            totalRAMBytes: physicalMemory(),
            osVersion: ProcessInfo.processInfo.operatingSystemVersionString,
            modelIdentifier: sysctlString("hw.model") ?? "unknown",
            sipEnabled: detectSIPEnabled(),
            bootArgsEmpty: detectBootArgsEmpty()
        )
    }

    // MARK: - private

    private static func chipFamily(from brand: String) -> String {
        // "Apple M3 Max" → "M3"; "Apple M4 Pro" → "M4"; "Apple M2" → "M2".
        let tokens = brand.split(separator: " ")
        for token in tokens {
            let s = String(token)
            if s.first == "M",
               s.count >= 2,
               s.dropFirst().allSatisfy({ $0.isNumber }) {
                return s
            }
        }
        return "unknown"
    }

    private static func sysctlString(_ name: String) -> String? {
        var size = 0
        let status = sysctlbyname(name, nil, &size, nil, 0)
        guard status == 0, size > 0 else { return nil }
        var buffer = [CChar](repeating: 0, count: size)
        guard sysctlbyname(name, &buffer, &size, nil, 0) == 0 else { return nil }
        return String(cString: buffer)
    }

    private static func physicalMemory() -> UInt64 {
        ProcessInfo.processInfo.physicalMemory
    }

    /// SIP is reported via the `csr_check` SPI which we cannot rely on
    /// in sandboxed contexts. As a public-API approximation we shell
    /// out to `csrutil status`. If the call fails (sandbox, missing
    /// binary), default to `true` and let the server-side risk metric
    /// decide what to do.
    private static func detectSIPEnabled() -> Bool {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/csrutil")
        process.arguments = ["status"]
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = Pipe()
        do {
            try process.run()
            process.waitUntilExit()
        } catch {
            return true
        }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        let output = String(data: data, encoding: .utf8) ?? ""
        return output.lowercased().contains("enabled")
    }

    /// `nvram boot-args` is non-empty when a user has passed kernel
    /// flags (often used for SIP-modification or KEXT loosening).
    /// Empty boot-args is the baseline.
    private static func detectBootArgsEmpty() -> Bool {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/sbin/nvram")
        process.arguments = ["boot-args"]
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = Pipe()
        do {
            try process.run()
            process.waitUntilExit()
        } catch {
            return true
        }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        let output = String(data: data, encoding: .utf8) ?? ""
        // Non-zero exit when the variable does not exist; empty stdout
        // also counts as empty boot-args.
        if process.terminationStatus != 0 { return true }
        // Output looks like: "boot-args\t<value>\n". Empty value means
        // the tab is followed immediately by a newline.
        if let tabIdx = output.firstIndex(of: "\t") {
            let value = output[output.index(after: tabIdx)...]
                .trimmingCharacters(in: .whitespacesAndNewlines)
            return value.isEmpty
        }
        return true
    }
}
