/**
 * Account HTTP client — delegates all account mutations over HTTP (SPEC §1.2).
 *
 * Operations: placeHold, settleHold, releaseHold, createAgent, disableSpecialist.
 * Every method returns a structured result (never throws on expected errors).
 */

export interface AccountClientConfig {
  baseUrl: string;
  apiKey: string;
}

export interface AccountClient {
  placeHold(params: {
    specialistId: string;
    costMills: number;
    identifier: string;
    ttlSeconds: number;
    bearer?: string;
  }): Promise<
    | { placed: true; holdId: string; expiresAt: string }
    | { placed: false; reason: string }
  >;

  settleHold(params: {
    holdId: string;
    identifier: string;
    finalCostMills?: number;
    bearer?: string;
  }): Promise<
    | { settled: true; eventId: string; refundedMills: number }
    | { settled: false; reason: string }
  >;

  releaseHold(params: {
    holdId: string;
    bearer?: string;
  }): Promise<
    | { released: true; alreadyClosed: boolean }
    | { released: false; reason: string }
  >;

  createAgent(params: {
    ownerId: string;
    label: string;
    bearer?: string;
  }): Promise<
    | { specialist: { id: string; apiKey: string } }
    | { error: string }
  >;

  disableSpecialist(params: {
    specialistId: string;
    bearer?: string;
  }): Promise<
    | { specialist: { id: string }; already: boolean }
    | { error: string }
  >;
}

export function createAccountClient(config: AccountClientConfig): AccountClient {
  const { baseUrl, apiKey } = config;

  const headers = (): Record<string, string> => ({
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`,
  });

  return {
    async placeHold(params) {
      try {
        const res = await fetch(`${baseUrl}/api/billing/holds`, {
          method: "POST",
          headers: headers(),
          body: JSON.stringify({
            specialist_id: params.specialistId,
            cost_mills: params.costMills,
            identifier: params.identifier,
            ttl_seconds: params.ttlSeconds,
          }),
        });

        const body = await res.json();

        if (!res.ok && res.status >= 400 && res.status < 500) {
          return { placed: false, reason: body.reason ?? body.error ?? "unknown" };
        }
        if (!res.ok) {
          return { placed: false, reason: `HTTP ${res.status}` };
        }

        return body;
      } catch (err) {
        return {
          placed: false,
          reason: `Network error: ${(err as Error).message}`,
        };
      }
    },

    async settleHold(params) {
      try {
        const body: Record<string, unknown> = {
          identifier: params.identifier,
        };
        if (params.finalCostMills !== undefined) {
          body.final_cost_mills = params.finalCostMills;
        }

        const res = await fetch(
          `${baseUrl}/api/billing/holds/${params.holdId}/settle`,
          {
            method: "POST",
            headers: headers(),
            body: JSON.stringify(body),
          },
        );

        const resBody = await res.json();

        if (!res.ok && res.status >= 400 && res.status < 500) {
          return {
            settled: false,
            reason: resBody.reason ?? resBody.error ?? "unknown",
          };
        }
        if (!res.ok) {
          return { settled: false, reason: `HTTP ${res.status}` };
        }

        return resBody;
      } catch (err) {
        return {
          settled: false,
          reason: `Network error: ${(err as Error).message}`,
        };
      }
    },

    async releaseHold(params) {
      try {
        const res = await fetch(
          `${baseUrl}/api/billing/holds/${params.holdId}/release`,
          {
            method: "POST",
            headers: headers(),
            body: "{}",
          },
        );

        const body = await res.json();

        if (!res.ok && res.status >= 400 && res.status < 500) {
          return {
            released: false,
            reason: body.reason ?? body.error ?? "unknown",
          };
        }
        if (!res.ok) {
          return { released: false, reason: `HTTP ${res.status}` };
        }

        return body;
      } catch (err) {
        return {
          released: false,
          reason: `Network error: ${(err as Error).message}`,
        };
      }
    },

    async createAgent(params) {
      try {
        const res = await fetch(`${baseUrl}/api/specialists/agent`, {
          method: "POST",
          headers: headers(),
          body: JSON.stringify({
            owner_id: params.ownerId,
            label: params.label,
          }),
        });

        const body = await res.json();

        if (!res.ok && res.status >= 400 && res.status < 500) {
          return { error: body.error ?? "unknown" };
        }
        if (!res.ok) {
          return { error: `HTTP ${res.status}` };
        }

        return body;
      } catch (err) {
        return { error: `Network error: ${(err as Error).message}` };
      }
    },

    async disableSpecialist(params) {
      try {
        const res = await fetch(
          `${baseUrl}/api/specialists/${params.specialistId}/disable`,
          {
            method: "POST",
            headers: headers(),
            body: "{}",
          },
        );

        const body = await res.json();

        if (!res.ok && res.status >= 400 && res.status < 500) {
          return { error: body.error ?? "unknown" };
        }
        if (!res.ok) {
          return { error: `HTTP ${res.status}` };
        }

        return body;
      } catch (err) {
        return { error: `Network error: ${(err as Error).message}` };
      }
    },
  };
}
