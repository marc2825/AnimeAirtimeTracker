// Generate proposed rules or audit a bucket. No mutating API calls, even in setup mode.
const periods = [["history/", 7], ["monthly/", 90], ["failed/", 7]];
const age = days => ({ type: "Age", maxAge: days * 86400 });
const lifecycle = periods.map(([prefix, days]) => ({
  id: "expire-" + prefix.slice(0, -1), enabled: true, conditions: { prefix },
  deleteObjectsTransition: { condition: age(days) }
}));
const lock = periods.slice(0, 2).map(([prefix, days]) => ({
  id: "protect-" + prefix.slice(0, -1), enabled: true, prefix, condition: { type: "Age", maxAgeSeconds: days * 86400 }
}));

const { CLOUDFLARE_ACCOUNT_ID: account, SNAPSHOT_BUCKET: bucket, R2_POLICY_READ_TOKEN: token } = process.env;
async function read(part) {
  if (!/^[0-9a-f]{32}$/.test(account ?? "") || !/^[a-z0-9-]+$/.test(bucket ?? "") || !token) throw new Error("Missing audit settings");
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${bucket}/${part}`, {
    headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`Cannot verify ${part}: HTTP ${response.status}`);
  return (await response.json()).result;
}

function verify(actual, expected, prefix, duration) {
  const rules = actual.filter(rule => rule.enabled);
  if (rules.length !== expected.length || !expected.every(item => rules.some(rule =>
    prefix(rule) === prefix(item) && duration(rule)?.type === "Age" &&
    duration(rule)?.maxAge === duration(item).maxAge && duration(rule)?.maxAgeSeconds === duration(item).maxAgeSeconds))) {
    throw new Error("Unexpected R2 policy. Compare active prefixes and retention with plan");
  }
}

if (process.argv[2] === "plan") {
  console.log(JSON.stringify({ lifecycle: { rules: lifecycle }, lock: { rules: lock } }, null, 2));
} else if (process.argv[2] === "check") {
  if ((await read("domains/managed")).enabled !== false || (await read("domains/custom")).domains.length) throw new Error("Public access must be disabled");
  verify((await read("lock")).rules, lock, r => r.prefix, r => r.condition);
  const rules = (await read("lifecycle")).rules;
  if (rules.some(r => r.enabled && r.storageClassTransitions?.length)) throw new Error("Expected Standard storage");
  verify(rules.filter(r => r.deleteObjectsTransition), lifecycle, r => r.conditions?.prefix, r => r.deleteObjectsTransition?.condition);
  console.log("Private access and retention checked");
} else throw new Error("Use plan or check");
