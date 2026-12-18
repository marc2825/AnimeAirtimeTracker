// Wrangler may infer the package name. Require a matching explicit target for each configuration.
const { WORKER_NAME, AAT_WRANGLER_MODE } = process.env;
const mode = process.argv[2];
const expected = mode === "preview" ? "anime-airtime-tracker-preview" : "anime-airtime-tracker";
if (AAT_WRANGLER_MODE !== "local" && (AAT_WRANGLER_MODE !== mode || WORKER_NAME !== expected)) {
  throw new Error("Explicit deployment mode and matching Worker target required");
}
