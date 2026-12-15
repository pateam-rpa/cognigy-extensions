const { execFileSync } = require("node:child_process");
const { mkdtempSync, copyFileSync, unlinkSync, rmdirSync } = require("node:fs");
const path = require("node:path");
const name = `topdesk-source-v${require("../package.json").version}.zip`;
const files = [
	"README.md", "DEVELOPMENT.md", "icon.png", "package.json", "package-lock.json",
	"scripts", "src", "tsconfig.json", "eslint.config.cjs"
];

// Always start from an empty archive, even if an earlier ZIP exists.
const dir = mkdtempSync(path.join(require("node:os").tmpdir(), "topdesk-source-"));
const output = path.join(dir, name);
if (process.platform === "win32") {
	execFileSync("tar.exe", ["-a", "-cf", output, ...files]);
} else {
	execFileSync("zip", ["-qr", output, ...files]);
}
copyFileSync(output, name);
unlinkSync(output);
rmdirSync(dir);
console.log(name);
