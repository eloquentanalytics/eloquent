import { randomUUID } from "node:crypto";
import type {
  CreateKeyInput,
  InsertAssessmentInput,
  KeyStore,
  ListHistoryInput,
  ListKeysInput,
  UpdateKeyInput,
} from "../src/lib/store.js";
import type { Assessment, KeyRecord, PromptRecord } from "../src/types.js";

export function createMemoryKeyStore(now: () => Date = () => new Date()): KeyStore {
  const keys = new Map<string, KeyRecord>();
  const assessments = new Map<string, Assessment[]>();
  const prompts = new Map<string, PromptRecord[]>();

  function ensureKey(key: string): KeyRecord {
    let k = keys.get(key);
    if (!k) {
      const t = now();
      k = {
        key,
        assessmentCount: 0,
        totalCostUsd: 0,
        halflifeHours: null,
        lastAssessedAt: null,
        nextRefreshAt: null,
        refreshIntervalHours: null,
        createdAt: t,
        updatedAt: t,
      };
      keys.set(key, k);
    }
    return k;
  }

  return {
    async getKey(key) {
      return keys.get(key) ?? null;
    },

    async upsertKey(input: CreateKeyInput) {
      const k = ensureKey(input.key);
      if (input.halflifeHours !== undefined) k.halflifeHours = input.halflifeHours;
      if (input.refreshIntervalHours !== undefined) k.refreshIntervalHours = input.refreshIntervalHours;
      k.updatedAt = now();
      return { ...k };
    },

    async updateKey(key, input: UpdateKeyInput) {
      const k = keys.get(key);
      if (!k) return null;
      if ("halflifeHours" in input) k.halflifeHours = input.halflifeHours ?? null;
      if ("refreshIntervalHours" in input) {
        const newInterval = input.refreshIntervalHours ?? null;
        k.refreshIntervalHours = newInterval;
        // Maintain next_refresh_at (option C / §3.1.1):
        //   - interval cleared → null: clear next_refresh_at.
        //   - interval set (null→N or N→M): set next_refresh_at = now()+N.
        if (newInterval === null) {
          k.nextRefreshAt = null;
        } else {
          k.nextRefreshAt = new Date(now().getTime() + newInterval * 3_600_000);
        }
      }
      k.updatedAt = now();
      return { ...k };
    },

    async deleteKey(key) {
      const existed = keys.delete(key);
      assessments.delete(key);
      prompts.delete(key);
      return existed;
    },

    async listKeys(input: ListKeysInput) {
      const t = now();
      let out: KeyRecord[] = [];
      for (const k of keys.values()) {
        if (input.prefix && !k.key.startsWith(input.prefix)) continue;
        if (input.stale) {
          if (!k.nextRefreshAt || k.nextRefreshAt.getTime() > t.getTime()) continue;
        }
        out.push(k);
      }
      out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      return out.slice(input.offset, input.offset + input.limit).map((k) => ({ ...k }));
    },

    async listAssessments(input: ListHistoryInput) {
      const list = assessments.get(input.key) ?? [];
      const sorted = [...list].sort((a, b) => b.assessedAt.getTime() - a.assessedAt.getTime());
      return sorted.slice(input.offset, input.offset + input.limit);
    },

    async insertAssessment(input: InsertAssessmentInput) {
      const k = ensureKey(input.key);
      const t = input.assessedAt ?? now();
      const a: Assessment = {
        id: randomUUID(),
        key: input.key,
        value: input.value,
        confidence: input.confidence,
        source: input.source,
        model: input.model ?? null,
        prompt: input.prompt ?? null,
        promptHash: input.promptHash ?? null,
        reasoning: input.reasoning ?? null,
        inputTokens: input.inputTokens ?? 0,
        outputTokens: input.outputTokens ?? 0,
        costUsd: input.costUsd ?? 0,
        latencyMs: input.latencyMs ?? null,
        isOutlier: input.isOutlier ?? false,
        assessedAt: t,
        createdAt: now(),
      };
      const list = assessments.get(input.key) ?? [];
      list.push(a);
      assessments.set(input.key, list);

      k.assessmentCount += 1;
      k.totalCostUsd += a.costUsd;
      if (!k.lastAssessedAt || k.lastAssessedAt.getTime() < t.getTime()) {
        k.lastAssessedAt = t;
      }
      if (k.refreshIntervalHours !== null) {
        k.nextRefreshAt = new Date(t.getTime() + k.refreshIntervalHours * 3_600_000);
      }
      k.updatedAt = now();
      return a;
    },

    async flagAssessmentOutlier(id, isOutlier) {
      for (const list of assessments.values()) {
        const a = list.find((x) => x.id === id);
        if (a) {
          a.isOutlier = isOutlier;
          return { ...a };
        }
      }
      return null;
    },

    async listPrompts(key) {
      const list = prompts.get(key) ?? [];
      return [...list].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    },

    async latestPrompt(key) {
      const list = await this.listPrompts(key);
      return list[0] ?? null;
    },

    async findDueKeys(t: Date, limit: number) {
      const due: Array<{ key: string; nextAt: Date }> = [];
      for (const k of keys.values()) {
        // Guard: only keys with a non-null interval are ever due (§3.1.2).
        if (
          k.refreshIntervalHours !== null &&
          k.nextRefreshAt &&
          k.nextRefreshAt.getTime() <= t.getTime()
        ) {
          due.push({ key: k.key, nextAt: k.nextRefreshAt });
        }
      }
      due.sort((a, b) => a.nextAt.getTime() - b.nextAt.getTime());
      const out: Array<{ key: string; latestPrompt: string | null }> = [];
      for (const d of due.slice(0, limit)) {
        const list = prompts.get(d.key) ?? [];
        const newest = list
          .slice()
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
        out.push({ key: d.key, latestPrompt: newest?.prompt ?? null });
      }
      return out;
    },

    async bumpNextRefreshSkipped(key: string, t: Date) {
      const k = keys.get(key);
      if (!k || k.refreshIntervalHours === null) return;
      k.nextRefreshAt = new Date(t.getTime() + k.refreshIntervalHours * 3_600_000);
      k.updatedAt = now();
    },

    async getStats(t: Date) {
      let assessmentCount = 0;
      let totalCost = 0;
      const sources = { llm: 0, manual: 0, import: 0 };
      for (const list of assessments.values()) {
        for (const a of list) {
          assessmentCount += 1;
          totalCost += a.costUsd;
          sources[a.source] += 1;
        }
      }
      let stale = 0;
      for (const k of keys.values()) {
        if (k.nextRefreshAt && k.nextRefreshAt.getTime() <= t.getTime()) stale += 1;
      }
      return {
        key_count: keys.size,
        assessment_count: assessmentCount,
        total_cost_usd: totalCost,
        stale_key_count: stale,
        sources,
      };
    },

    async recordPrompt(key, prompt, promptHash) {
      ensureKey(key);
      const list = prompts.get(key) ?? [];
      const existing = list.find((p) => p.promptHash === promptHash);
      if (existing) return { ...existing };
      const p: PromptRecord = {
        id: randomUUID(),
        key,
        prompt,
        promptHash,
        createdAt: now(),
      };
      list.push(p);
      prompts.set(key, list);
      return p;
    },
  };
}
