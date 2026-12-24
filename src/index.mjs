import { report, run } from "./main.mjs";

try {
  await run(process.env);
} catch (error) {
  report(error);
  process.exitCode = 1;
}
