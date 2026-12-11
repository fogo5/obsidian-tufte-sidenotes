// Builds dist/ and, with --install, copies the plugin into a vault.
import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";

// Vault to install into: $VAULT, or the path in a local (git-ignored) .vault file.
const VAULT = process.env.VAULT ?? (fs.existsSync(".vault") ? fs.readFileSync(".vault", "utf8").trim() : undefined);
if (process.argv.includes("--install") && !VAULT) {
  console.error("Set VAULT=/path/to/vault, or put the path in a .vault file, to install.");
  process.exit(1);
}
const prod = process.argv.includes("--prod");
const install = process.argv.includes("--install");
const watch = process.argv.includes("--watch");

const copyOut = {
  name: "copy-out",
  setup(build) {
    build.onEnd((res) => {
      if (res.errors.length) return;
      fs.copyFileSync("manifest.json", "dist/manifest.json");
      fs.copyFileSync("src/styles.css", "dist/styles.css");
      if (install) {
        const dir = path.join(VAULT, ".obsidian/plugins/tufte-sidenotes");
        fs.mkdirSync(dir, { recursive: true });
        for (const f of ["main.js", "manifest.json", "styles.css"]) fs.copyFileSync(`dist/${f}`, path.join(dir, f));
        console.log("installed to", dir);
      }
    });
  },
};

const ctx = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  format: "cjs",
  target: "es2020",
  platform: "browser",
  outfile: "dist/main.js",
  external: ["obsidian", "electron", "@codemirror/*", "@lezer/*"],
  minify: prod,
  sourcemap: prod ? false : "inline",
  logLevel: "info",
  plugins: [copyOut],
});
if (watch) await ctx.watch();
else { await ctx.rebuild(); await ctx.dispose(); }
