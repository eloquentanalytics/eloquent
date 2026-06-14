package runtime

// isUnixSocketPath reports whether an Ollama endpoint string names a
// filesystem socket path (begins with "/" or "~") rather than a
// "host:port" TCP target. Used by OllamaClient to pick the dialer and
// the request base URL.
func isUnixSocketPath(p string) bool {
	return len(p) > 0 && (p[0] == '/' || p[0] == '~')
}
