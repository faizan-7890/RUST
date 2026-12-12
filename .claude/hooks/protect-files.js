// PreToolUse hook: block Claude from editing secrets and generated build output.
// Exit code 2 blocks the tool call and feeds stderr back to Claude.

const PROTECTED = [
  [/(^|\/)\.env(\.(?!example$)[^/]+)?$/, "env files hold secrets (edit .env.example instead)"],
  [/(^|\/)\.firebaserc$/, ".firebaserc is local project config (edit .firebaserc.example instead)"],
  [/(^|\/)www\/(pkg|pkg-simd|dist)\//, "generated build output; change src/ or www/ sources and rebuild with ./build.sh"],
];

let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  const toolInput = JSON.parse(input || "{}").tool_input || {};
  const filePath = (toolInput.file_path || "").replace(/\\/g, "/");

  for (const [pattern, reason] of PROTECTED) {
    if (pattern.test(filePath)) {
      process.stderr.write(`Blocked edit to ${filePath}: ${reason}\n`);
      process.exit(2);
    }
  }
});
