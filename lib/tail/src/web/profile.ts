import type { ServiceProfile } from "eloquentsurfaces";

/**
 * The tail service's structured "decision object" (SPEC §10).
 * eloquentsurfaces renders this into the stock agent homepage and llms.txt.
 */
export const tailServiceProfile: ServiceProfile = {
  coreClaim: "Real-time log streaming for the Eloquent platform",
  tagline:
    "Follow the platform's logs in real time over WebSocket, SSE, or " +
    "plain HTTP. Filter by service, severity, text pattern, or " +
    "structured field.",
  summary:
    "Tail reads from the host's systemd journal — where Docker's " +
    "journald driver ships every container's stdout — and streams " +
    "normalized JSON to authenticated clients. The operator maintains " +
    "a whitelist of who can connect. Filters narrow the stream " +
    "server-side. Three transports (WebSocket, SSE, HTTP chunked) " +
    "deliver the same structured format.",
  useWhen: [
    "You need to watch platform logs in real time.",
    "You are debugging an issue and need to see what a service is doing right now.",
    "You want to monitor errors across all services from a single stream.",
    "You need to give a debugging agent temporary log access without sharing SSH.",
  ],
  doNotUseWhen: [
    "You need to search historical logs beyond journald retention.",
    "You need log aggregation, metrics, or dashboards.",
    "You need to modify service behavior (use the service's own API).",
    "You need to manage containers (use Docker directly).",
  ],
  inputs: [
    "Filter parameters: service names, severity level, text pattern, field matches.",
    "A since timestamp for replaying recent history.",
  ],
  outputs: [
    "A stream of structured JSON log entries matching the filters.",
    "Whitelist and connection management for access control.",
  ],
  decisionRule:
    "Choose tail when you need to see what the platform is doing right " +
    "now. It is the real-time debugging window for the operator.",
  endpoint: "GET /api/tail",
};
