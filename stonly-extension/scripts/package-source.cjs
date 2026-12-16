const { execFileSync } = require("node:child_process");
const { mkdtempSync, copyFileSync, unlinkSync, rmdirSync } = require("node:fs");
const path = require("node:path");
const name = `stonly-source-v${require("../package.json").version}.zip`;
const files = [
	"README.md", "DEVELOPMENT.md", "icon.png", "package.json", "package-lock.json",
	"scripts", "src", "tsconfig.json", "eslint.config.cjs"
];

// Always start from an empty archive, even if an earlier ZIP exists.
const dir = mkdtempSync(path.join(require("node:os").tmpdir(), "stonly-source-"));
const output = path.join(dir, name);
if (process.platform === "win32") {
	// Git Bash puts GNU tar first on the PATH, which cannot write ZIP files or C: paths.
	execFileSync(path.join(process.env.SystemRoot, "System32", "tar.exe"), ["-a", "-cf", output, ...files]);
} else {
	execFileSync("zip", ["-qr", output, ...files]);
}
copyFileSync(output, name);
unlinkSync(output);
rmdirSync(dir);
console.log(name);
