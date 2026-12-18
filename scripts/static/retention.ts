export const FAILURE_LIMIT = 10;

export function checkCapacity(bytes: number) {
  if (!Number.isSafeInteger(bytes) || bytes > 9_000_000_000) {
    throw new Error("R2 safety limit reached. Check lifecycle and storage");
  }
}

type Item = { Key: string; Size: number; LastModified: string };
export function budget(items: Item[], extraBytes: number, now = Date.now()) {
  let bytes = extraBytes;
  const counts = { history: 0, monthly: 0, failed: 0, probes: 0 };
  for (const item of items) {
    if (!Number.isSafeInteger(item.Size) || item.Size < 0) throw new Error("Invalid R2 object size");
    bytes += item.Size;
    const group = item.Key.split("/")[0];
    if (group !== "history" && group !== "monthly" && group !== "failed") continue;
    // Locked staging probes stay for up to 90 days. Include their bytes and age,
    // but never count a 36-byte UUID as a recoverable database generation.
    if (item.Size === 36 && /^(history|monthly|failed)\/probe-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.txt$/.test(item.Key)) {
      counts.probes++;
    } else counts[group]++;
    const age = (now - Date.parse(item.LastModified)) / 86400000;
    if (!Number.isFinite(age) || age > (group === "monthly" ? 93 : 10)) throw new Error("Check R2 lifecycle: expired objects");
  }
  checkCapacity(bytes);
  if (counts.history >= 48 || counts.monthly >= 5) {
    console.warn("::warning::High R2 generation count. Check retention rules and manual runs.");
  }
  if (counts.failed >= FAILURE_LIMIT) {
    console.warn(`::warning::R2 failed/ contains ${counts.failed} snapshots. Further quarantine uploads are paused.`);
  }
  return { ...counts, projectedBytes: bytes };
}

const periods = [["history/", 7], ["monthly/", 90], ["failed/", 7]] as const;

export const plan = {
  lifecycle: { rules: periods.map(([prefix, days]) => ({
    id: "expire-" + prefix.slice(0, -1), enabled: true, conditions: { prefix },
    deleteObjectsTransition: { condition: { type: "Age", maxAge: days * 86400 } }
  })) },
  lock: { rules: periods.slice(0, 2).map(([prefix, days]) => ({
    id: "protect-" + prefix.slice(0, -1), enabled: true, prefix,
    condition: { type: "Age", maxAgeSeconds: days * 86400 }
  })) }
};

type Rule = {
  enabled: boolean;
  prefix?: string;
  condition?: { type: string; maxAgeSeconds?: number };
  conditions?: { prefix?: string };
  deleteObjectsTransition?: { condition?: { type: string; maxAge?: number } };
  storageClassTransitions?: unknown[];
};

// Report every mismatch, without disclosing unrelated rule names, object keys or hosts.
export function issues(locks: Rule[], lifecycle: Rule[]) {
  const problems: string[] = [];
  const active = locks.filter(r => r.enabled);
  const deletes = lifecycle.filter(r => r.enabled && r.deleteObjectsTransition);
  for (const { prefix, condition } of plan.lock.rules) {
    if (!active.some(r => r.prefix === prefix && r.condition?.type === "Age" &&
      r.condition.maxAgeSeconds === condition.maxAgeSeconds)) problems.push("lock " + prefix);
  }
  for (const { conditions, deleteObjectsTransition } of plan.lifecycle.rules) {
    if (!deletes.some(r => r.conditions?.prefix === conditions.prefix && r.deleteObjectsTransition?.condition?.type === "Age" &&
      r.deleteObjectsTransition.condition.maxAge === deleteObjectsTransition.condition.maxAge)) problems.push("expiry " + conditions.prefix);
  }
  if (active.length > plan.lock.rules.length || deletes.length > plan.lifecycle.rules.length) problems.push("extra active rules");
  if (lifecycle.some(r => r.enabled && r.storageClassTransitions?.length)) problems.push("storage class transition");
  return problems;
}

type ObjectRow = { key: string; size: number; last_modified: string; storage_class: string };

export function auditListing(rows: ObjectRow[], live: boolean, now = Date.now()) {
  if (rows.length >= 1000 || rows.some(r => r.storage_class !== "Standard")) throw new Error("Check listing and storage class");
  const totals = budget(rows.map(r => ({ Key: r.key, Size: r.size, LastModified: r.last_modified })), 0, now);
  if (live) {
    const recent = (r: ObjectRow, days: number) => {
      const elapsed = now - Date.parse(r.last_modified);
      return r.size > 32 && elapsed >= 0 && elapsed <= days * 86400000;
    };
    if (!rows.some(r => r.key === "current.v1" && recent(r, 2))) throw new Error("Missing or stale current snapshot");
    if (!rows.some(r => /^monthly\/\d{4}-\d{2}\.bin$/.test(r.key) && recent(r, 35))) throw new Error("Missing recent R2 monthly snapshot");
  }
  return totals;
}
