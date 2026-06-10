/**
 * HTTP client for delegated writes to the account service (SPEC §1.2).
 *
 * The models service calls account to provision worker specialists and
 * to disable them on decommission.
 */

export interface AccountClient {
  createAgent(params: {
    ownerId: string;
    label: string;
    bearer: string;
  }): Promise<
    | { specialist: { id: string; apiKey: string } }
    | { error: string }
  >;

  disableSpecialist(params: {
    specialistId: string;
    bearer: string;
  }): Promise<
    | { specialist: { id: string }; already: boolean }
    | { error: string }
  >;
}

export function createAccountClient(opts: {
  baseUrl: string;
  apiKey: string;
}): AccountClient {
  const { baseUrl, apiKey } = opts;

  return {
    async createAgent({ ownerId, label, bearer }) {
      try {
        const res = await fetch(`${baseUrl}/api/specialists/agent`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${bearer}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ owner_id: ownerId, label }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({ error: res.statusText }));
          return { error: (body as any).error ?? res.statusText };
        }
        return await res.json() as { specialist: { id: string; apiKey: string } };
      } catch (err) {
        return { error: `Account unreachable: ${(err as Error).message}` };
      }
    },

    async disableSpecialist({ specialistId, bearer }) {
      try {
        const res = await fetch(`${baseUrl}/api/specialists/${specialistId}/disable`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${bearer}`,
            "Content-Type": "application/json",
          },
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({ error: res.statusText }));
          return { error: (body as any).error ?? res.statusText };
        }
        return await res.json() as { specialist: { id: string }; already: boolean };
      } catch (err) {
        return { error: `Account unreachable: ${(err as Error).message}` };
      }
    },
  };
}
