import Foundation
import EloquentPool

// XPC runtime service entry point.
//
// This binary is packaged as EloquentPoolRuntime.xpc inside
// EloquentPool.app/Contents/XPCServices/. It is launched on demand
// by launchd when the app shell creates an NSXPCConnection to
// `com.eloquentanalytics.pool.runtime`.
//
// Because launchd is the effective parent and the .xpc bundle is
// codesigned with EloquentPoolRuntime.entitlements (which omit
// `com.apple.security.network.client`), this process and every
// subprocess it spawns run inside a sandbox that the kernel will
// not let make outbound network calls. That is the load-bearing
// guarantee of the verification stack.
//
// Do not add `Process()` spawns here that reach the network. They
// will fail at the syscall — which is what we want — but the
// failure modes should not be a surprise to future maintainers.

let listenerDelegate = ServiceListenerDelegate()
let listener = NSXPCListener.service()
listener.delegate = listenerDelegate
listener.resume()
