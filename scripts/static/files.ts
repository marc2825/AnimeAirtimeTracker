import { createHash, randomUUID } from "node:crypto";
import { cp, link, mkdir, readFile, readdir, rename, symlink, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";

export function digest(data: Buffer | string) {
  return createHash("sha256").update(data).digest("hex");
}

export function segment(value: string) {
  if (!value || value === "." || value === ".." || /[\s/\\?#%&\x00]/.test(value) || Buffer.byteLength(value) > 240) {
    throw new Error("Invalid route segment");
  }
  return value;
}

export type Manifest = { activeAssets?: string[]; source: string; pages: Record<string, { input: string; hash: string }>; files: Record<string, string> };

export class Release {
  readonly base: string;
  readonly current: string;
  readonly stage: string;
  readonly root: string;
  readonly manifest: Manifest = { source: "", pages: {}, files: {} };
  previous?: Manifest;
  rendered = 0;
  reused = 0;

  constructor(base: string) {
    this.base = resolve(base);
    this.current = resolve(this.base, "current");
    this.stage = resolve(this.base, "releases", randomUUID());
    this.root = resolve(this.stage, "public");
  }

  async begin() {
    await mkdir(this.root, { recursive: true });
    try {
      this.previous = JSON.parse(await readFile(resolve(this.current, "manifest.json"), "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  async verifyPrevious() {
    if (!this.previous) throw new Error("No previous release");
    const root = resolve(this.current, "public");
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    let count = 0;
    for (const entry of entries) {
      if (entry.isDirectory()) continue;
      const file = resolve(entry.parentPath, entry.name);
      const name = relative(root, file);
      if (!entry.isFile() || digest(await readFile(file)) !== this.previous.files[name]) {
        throw new Error("Damaged release: " + name);
      }
      count++;
    }
    if (!count || count !== Object.keys(this.previous.files).length) throw new Error("Incomplete release");
  }

  async write(file: string, body: string | Buffer) {
    const dest = resolve(this.root, file);
    if (!dest.startsWith(this.root + "/")) throw new Error("Invalid output path");
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, body, { flag: "wx" });
  }

  private dataPaths = new Set<string>();
  async data(value: unknown) {
    const bytes = JSON.stringify(value);
    const path = `data/${digest(bytes).slice(0, 32)}.json`;
    if (!this.dataPaths.has(path)) {
      this.dataPaths.add(path);
      await this.write(path, bytes);
    }
    return "/" + path;
  }

  async page(route: string, input: string, render: () => Promise<string>) {
    const file = route === "/" ? "index.html" : route.slice(1) + ".html";
    const old = this.previous?.pages[file];
    if (old?.input === input) {
      const src = resolve(this.current, "public", file);
      if (digest(await readFile(src)) !== old.hash) throw new Error(`Damaged cached page: ${file}`);
      const dest = resolve(this.root, file);
      await mkdir(dirname(dest), { recursive: true });
      await link(src, dest);
      this.manifest.pages[file] = old;
      this.reused++;
      return;
    }
    const html = await render();
    if (!html.includes("<main") || !html.includes("</html>") || /role="alert"|<template id="B:|hidden id="S:|<!--\$!|data-render-error=/.test(html)) {
      throw new Error(`Incomplete page: ${route}`);
    }
    await this.write(file, html);
    this.manifest.pages[file] = { input, hash: digest(html) };
    this.rendered++;
  }

  async finish() {
    const counts: Record<string, number> = {};
    let bytes = 0, max = 0, links = 0;
    const files = new Set((await readdir(this.root, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile()).map((entry) => relative(this.root, resolve(entry.parentPath, entry.name))));
    // During global propagation, old HTML may still request its content-addressed dependencies.
    // Retain exactly the previous generation, never old HTML, sitemaps or live status.
    this.manifest.activeAssets = [...files].filter((name) => /^(data|assets)\//.test(name)).sort();
    for (const file of this.previous?.activeAssets ?? []) {
      if (files.has(file)) continue;
      if (!/^(data|assets)\/[a-zA-Z0-9_.-]+$/.test(file)) throw new Error("Unexpected asset path");
      const src = resolve(this.current, "public", file);
      if (digest(await readFile(src)) !== this.previous?.files[file]) throw new Error("Damaged previous asset");
      await mkdir(dirname(resolve(this.root, file)), { recursive: true });
      await link(src, resolve(this.root, file));
      files.add(file);
    }
    if (files.size > 20000) throw new Error("Free asset count exceeded");
    const missing = new Set<string>();
    for (const file of [...files].sort()) {
      const raw = await readFile(resolve(this.root, file));
      const ext = file.split(".").pop()!;
      counts[ext] = (counts[ext] ?? 0) + 1;
      if (raw.length > 25 * 1024 * 1024 || !raw.length) throw new Error(`Invalid asset size: ${file}`);
      bytes += raw.length;
      max = Math.max(max, raw.length);
      this.manifest.files[file] = digest(raw);
      if (!/\.(html|xml)$/.test(file)) continue;
      const html = raw.toString();
      for (const m of html.matchAll(/(?:\s(?:href|src|action)="|<loc>)([^"<]+)/g)) {
        const target = new URL(m[1]!, process.env.SITE_URL);
        if (target.origin !== process.env.SITE_URL) continue;
        links++;
        const path = decodeURIComponent(target.pathname).slice(1) || "index.html";
        if (!files.has(path) && !files.has(path + ".html")) missing.add(file + " → " + path);
      }
    }
    if (missing.size) throw new Error(`Broken links (${missing.size}): ${[...missing].slice(0, 10)}`);
    console.log(JSON.stringify({ counts, files: files.size, bytes, max, links, rendered: this.rendered, reused: this.reused }));
    await writeFile(resolve(this.stage, "manifest.json"), JSON.stringify(this.manifest));
    const pending = this.stage + ".link";
    await symlink(relative(this.base, this.stage), pending);
    // Move a relative link within the same filesystem. Prior releases remain intact for rollback.
    await rename(pending, this.current);
  }

  async copyAssets(assets: string) {
    const png = await readFile("app/apple-icon.png");
    const ico = Buffer.from([0, 0, 1, 0, 1, 0, png.readUInt32BE(16), png.readUInt32BE(20), 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 22, 0, 0, 0]);
    ico.writeUInt32LE(png.length, 14);
    await this.write("favicon.ico", Buffer.concat([ico, png]));
    await this.write("apple-touch-icon.png", png);
    await this.write("apple-touch-icon-precomposed.png", png);
    await cp(assets, resolve(this.root, "assets"), { recursive: true });
    for (const file of ["apple-icon.png", "icon.svg", "opengraph-image.png", "twitter-image.png"]) {
      await cp("app/" + file, resolve(this.root, file));
    }
  }
}
