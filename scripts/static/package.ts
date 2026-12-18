/** Compile the same pages twice. Only queryable views and interactive controls enter the browser build. */
import { build, type Plugin } from "esbuild";
import { transform } from "lightningcss";
import { createHash } from "node:crypto";
import { readFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { basename, relative, resolve } from "node:path";

const controls = new Map([
  ["CountUp", "CountUp"], ["Heatmap", "WeekdayHourHeatmap"], ["ChartExport", "ChartExport"],
  ["NowLine", "NowLine"], ["MonthCalendar", "MonthCalendar"], ["NextAiring", "NextAiring"], ["StripTooltip", "StripTooltip"]
]);
const css = new Map<string, string>();
const hash = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");

function adapter(browser: boolean): Plugin {
  return {
    name: "airtime",
    setup(builder) {
      builder.onResolve({ filter: /^next\/(cache|link|navigation|server)$/ }, () => ({ path: resolve("src/static/navigation.tsx") }));
      if (browser) {
        builder.onResolve({ filter: /^@\/server\/cache$/ }, () => ({ path: resolve("src/static/navigation.tsx") }));
        builder.onResolve({ filter: /^@\/lib\/query-view$/ }, () => ({ path: resolve("src/static/query-view.tsx") }));
        builder.onResolve({ filter: /^@\/server\/queries\// }, () => ({ path: resolve("src/static/browser-queries.ts") }));
      } else {
        // The HTML must include the actual body without streamed fallback templates or reveal scripts.
        builder.onResolve({ filter: /^react$/ }, ({ namespace }) => namespace === "static-react"
          ? { path: "react", external: true } : { path: "react", namespace: "static-react" });
        builder.onLoad({ filter: /.*/, namespace: "static-react" }, () => ({
          contents: 'export * from "react"; export function Suspense({ children }) { return children; }'
        }));
        builder.onResolve({ filter: /^@\/generated\/prisma\/client$/ }, () => ({ path: resolve("src/generated/prisma/client.ts"), external: true }));
        builder.onResolve({ filter: /^@\/server\/queries\// }, ({ importer }) =>
          /^(app|src\/analysis)\//.test(relative(".", importer)) ? { path: resolve("scripts/static/queries.ts") } : undefined);
        // Wrap the exported controls on the publisher side only. Their props are all plain data.
        builder.onResolve({ filter: /\/(CountUp|Heatmap|ChartExport|NowLine|MonthCalendar|NextAiring|StripTooltip)$/ }, ({ path, resolveDir }) => ({
          path: resolve(path.startsWith("@/") ? "src" : resolveDir, path.replace(/^@\//, "")) + ".tsx",
          namespace: "control"
        }));
        builder.onLoad({ filter: /.*/, namespace: "control" }, ({ path }) => {
          const name = controls.get(basename(path, ".tsx"))!;
          return { resolveDir: process.cwd(), contents: `import { island } from "./src/static/island";
            import { ${name} as View } from ${JSON.stringify(path)};
            export const ${name} = island("${name}", View);` };
        });
      }
      builder.onLoad({ filter: /\.module\.css$/ }, async ({ path }) => {
        const filename = relative(".", path);
        const result = transform({ filename, code: await readFile(path), cssModules: true, minify: true });
        css.set(filename, result.code.toString());
        const classes = Object.fromEntries(Object.entries(result.exports!).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, value]) => [key, value.name]));
        return { contents: JSON.stringify(classes), loader: "json" };
      });
    }
  };
}

export async function compile() {
  await mkdir(".artifacts", { recursive: true });
  const dir = await mkdtemp(resolve(".artifacts/publisher-"));
  const assets = resolve(dir, "assets");
  const common = { bundle: true, format: "esm", jsx: "automatic", logLevel: "warning" } as const;
  const output = await build({
    ...common, entryPoints: ["src/static/client.tsx"], outdir: assets, entryNames: "[name]-[hash]", splitting: true, metafile: true,
    platform: "browser", target: "es2022", minify: true, plugins: [adapter(true)],
    define: { "process.env.SITE_URL": JSON.stringify(process.env.SITE_URL), "process.env.VERCEL_PROJECT_PRODUCTION_URL": "undefined" }
  });
  for (const input of Object.keys(output.metafile.inputs)) {
    if (/src\/(server|generated|ingest)\/|node_modules\/(pg|@prisma)\//.test(input)) throw new Error(`Server import in browser: ${input}`);
  }
  const js = basename(Object.keys(output.metafile.outputs).find((key) => key.endsWith(".js") && output.metafile.outputs[key]!.entryPoint === "src/static/client.tsx")!);
  const bundle = resolve(dir, "generate.mjs");
  await build({
    ...common, entryPoints: ["scripts/static/generate.tsx"], outfile: bundle, platform: "node", target: "node24",
    external: ["pg", "@prisma/*", "react", "react-dom/*", "zod"], plugins: [adapter(false)],
    define: { "process.env.STATIC_SITE": JSON.stringify("true") }
  });
  const styles = await Promise.all(["tokens", "base"].map((name) => readFile(`src/styles/${name}.css`, "utf8")));
  styles.push(":root{--font-geist:'Geist Variable';--font-geist-mono:'Geist Mono Variable';--font-noto-jp:'Noto Sans JP Variable'}");
  for (const font of ["geist", "geist-mono", "noto-sans-jp"]) {
    const root = resolve("node_modules/@fontsource-variable", font);
    let source = await readFile(resolve(root, "index.css"), "utf8");
    for (const match of source.matchAll(/url\(\.\/files\/([\w.-]+)\)/g)) {
      const file = match[1]!;
      const bytes = await readFile(resolve(root, "files", file));
      const name = hash(bytes).slice(0, 16) + "-" + file;
      await writeFile(resolve(assets, name), bytes);
      source = source.replaceAll("./files/" + file, "./" + name);
    }
    styles.push(source.replaceAll("./files/", "./"));
    const license = await readFile(resolve(root, "LICENSE"));
    await writeFile(resolve(assets, hash(license).slice(0, 16) + "-" + font + "-LICENSE.txt"), license);
  }
  for (const key of [...css.keys()].sort()) styles.push(css.get(key)!);
  const sheet = transform({ filename: "site.css", code: Buffer.from(styles.join("\n")), minify: true }).code;
  const style = "site-" + hash(sheet).slice(0, 16) + ".css";
  await writeFile(resolve(assets, style), sheet);
  const images = await Promise.all(["apple-icon.png", "icon.svg", "opengraph-image.png", "twitter-image.png"].map(async (name) => hash(await readFile("app/" + name))));
  const version = hash(JSON.stringify([images, hash(await readFile(bundle)), js, style, process.env.SITE_URL,
    process.env.GOOGLE_SITE_VERIFICATION, process.env.BING_SITE_VERIFICATION, hash(await readFile("package-lock.json"))]));
  return { assets, js, style, version, bundle };
}

export type Assets = Awaited<ReturnType<typeof compile>>;
