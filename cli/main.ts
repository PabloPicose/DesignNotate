import { runCli } from "./terminal";
import { errorMessage } from "../src/metadata";

try {
  const result = await runCli(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(result.output, null, 2)}\n`);
  process.exitCode = result.exitCode;
} catch (error) {
  process.stderr.write(`${JSON.stringify({ ok: false, code: "command-error", message: errorMessage(error) })}\n`);
  process.exitCode = 2;
}
