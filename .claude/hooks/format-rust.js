// PostToolUse hook: run rustfmt on any .rs file Claude just wrote or edited.

const { spawnSync } = require("node:child_process");

let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  const payload = JSON.parse(input || "{}");
  const filePath = payload.tool_response?.filePath || payload.tool_input?.file_path || "";
  if (!filePath.endsWith(".rs")) return;

  const result = spawnSync("rustfmt", ["--edition", "2021", filePath], { encoding: "utf8" });
  if (result.status !== 0) {
    process.stderr.write(`rustfmt failed on ${filePath}:\n${result.stderr}`);
  }
});
