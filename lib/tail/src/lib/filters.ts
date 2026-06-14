/**
 * Filter engine (SPEC §4).
 *
 * All active filters are ANDed together. Within `service`, values are ORed.
 * The `level` filter is a minimum threshold.
 */

import type { LogEntry } from "../journal.js";

export interface TailFilters {
  /** Comma-separated or array of service names. "*" = all. */
  service?: string | string[];
  /** Minimum severity level (threshold, not exact match). Default: info. */
  level?: string;
  /** Case-insensitive substring match on msg. */
  pattern?: string;
  /** Regex match on msg. Mutually exclusive with pattern. */
  regex?: string;
  /** Structured field matches. Array of "key:value" strings. */
  field?: string[];
  /** ISO 8601 timestamp or duration for journal --since replay. */
  since?: string;
}

const LEVEL_ORDER: Record<string, number> = {
  trace: 0,
  debug: 1,
  info: 2,
  warn: 3,
  error: 4,
  fatal: 5,
};

function levelNum(level: string): number {
  return LEVEL_ORDER[level] ?? 2; // default to info
}

/** Parse service filter into a set. "*" or empty → null (all pass). */
function parseServices(svc: string | string[] | undefined): Set<string> | null {
  if (!svc || svc === "*") return null;
  const list = Array.isArray(svc) ? svc : svc.split(",").map((s) => s.trim());
  if (list.length === 0 || (list.length === 1 && list[0] === "*")) return null;
  return new Set(list);
}

export interface CompiledFilter {
  /** Returns true if the entry passes the filter. */
  matches(entry: LogEntry): boolean;
  /** The raw filters for serialization. */
  raw: TailFilters;
}

/**
 * Compile filters into a fast matcher function.
 */
export function compileFilters(filters: TailFilters): CompiledFilter {
  const services = parseServices(filters.service);
  const minLevel = levelNum(filters.level ?? "info");
  const pattern = filters.pattern?.toLowerCase();
  const regex = filters.regex ? new RegExp(filters.regex, "i") : null;
  const fieldMatches = (filters.field ?? []).map((f) => {
    const colonIdx = f.indexOf(":");
    if (colonIdx === -1) return { key: f, value: "" };
    return { key: f.slice(0, colonIdx), value: f.slice(colonIdx + 1) };
  });

  return {
    raw: filters,
    matches(entry: LogEntry): boolean {
      // Service filter (OR within)
      if (services && !services.has(entry.service)) return false;

      // Level threshold
      if (levelNum(entry.level) < minLevel) return false;

      // Pattern (substring, case-insensitive)
      if (pattern && !entry.msg.toLowerCase().includes(pattern)) return false;

      // Regex
      if (regex && !regex.test(entry.msg)) return false;

      // Field matches (all must match)
      for (const { key, value } of fieldMatches) {
        const fieldVal = entry.fields[key];
        if (fieldVal === undefined) return false;
        if (String(fieldVal) !== value) return false;
      }

      return true;
    },
  };
}

/**
 * Parse filter parameters from URL query string.
 */
export function parseFiltersFromQuery(query: Record<string, string | string[] | undefined>): TailFilters {
  const filters: TailFilters = {};

  if (query.service) {
    filters.service = Array.isArray(query.service) ? query.service.join(",") : query.service;
  }
  if (query.level) {
    filters.level = Array.isArray(query.level) ? query.level[0] : query.level;
  }
  if (query.pattern) {
    filters.pattern = Array.isArray(query.pattern) ? query.pattern[0] : query.pattern;
  }
  if (query.regex) {
    filters.regex = Array.isArray(query.regex) ? query.regex[0] : query.regex;
  }
  if (query.field) {
    filters.field = Array.isArray(query.field) ? query.field : [query.field];
  }
  if (query.since) {
    filters.since = Array.isArray(query.since) ? query.since[0] : query.since;
  }

  // pattern and regex are mutually exclusive (SPEC §4.1)
  if (filters.pattern && filters.regex) {
    delete filters.pattern;
  }

  return filters;
}

/**
 * Enforce scope intersection (SPEC §5.4).
 *
 * The effective scope is the intersection of what the caller requests
 * (via filter parameters) and what the whitelist row allows.
 * If the caller requests services outside their scope, reject with 403.
 */
export function enforceScopes(
  filters: TailFilters,
  scopes: { services: string | string[]; level: string },
): { allowed: true } | { allowed: false; reason: string } {
  // Check service scope
  if (scopes.services !== "*") {
    const allowedServices = new Set(
      Array.isArray(scopes.services) ? scopes.services : [scopes.services],
    );
    const requested = filters.service;
    if (requested && requested !== "*") {
      const requestedList = Array.isArray(requested)
        ? requested
        : requested.split(",").map((s) => s.trim());
      for (const svc of requestedList) {
        if (!allowedServices.has(svc)) {
          return { allowed: false, reason: `Service '${svc}' not in scope` };
        }
      }
    }
  }

  // If scopes restrict services but caller didn't specify, inject the scope's services
  if (scopes.services !== "*") {
    if (!filters.service || filters.service === "*") {
      filters.service = Array.isArray(scopes.services) ? scopes.services.join(",") : scopes.services;
    }
  }

  // Check level scope — caller cannot request a lower level than allowed.
  // When the caller omits level (filters.level is undefined), clamp up to the
  // scope minimum rather than 403-ing: effective = max("info", scopes.level).
  // Only an explicitly-supplied level that is below the scope minimum is an error.
  const scopeMinLevel = levelNum(scopes.level);
  if (filters.level === undefined) {
    // Omitted: apply the clamp. "info" is the default floor; never lower than info.
    const defaultLevel = levelNum("info");
    if (scopeMinLevel > defaultLevel) {
      filters.level = scopes.level;
    } else {
      filters.level = "info";
    }
  } else {
    // Explicit: reject if below scope minimum.
    const requestedLevel = levelNum(filters.level);
    if (requestedLevel < scopeMinLevel) {
      return {
        allowed: false,
        reason: `Requested level '${filters.level}' is below scope minimum '${scopes.level}'`,
      };
    }
  }

  return { allowed: true };
}
