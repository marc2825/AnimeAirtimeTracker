// Wrangler may infer package.json's name in an agent session. Require the caller to opt in
// to this exact type of build and supply the same explicit target used for --name.
const { WORKER_NAME, AAT_WRANGLER_MODE } = process.env;
const preview = process.argv[2] === "preview";
if (AAT_WRANGLER_MODE !== "local" && (AAT_WRANGLER_MODE !== process.argv[2] ||
    !/^[a-z0-9][a-z0-9-]{1,61}$/.test(WORKER_NAME ?? "") ||
    preview !== (WORKER_NAME === "anime-airtime-tracker-preview"))) {
  throw new Error("Explicit deployment mode and matching Worker target required");
}
