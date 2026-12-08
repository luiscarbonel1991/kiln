// A cut-out process that writes down everything it was given (its
// environment, its arguments, what it read), beside the model path and on
// stderr, then answers a mask.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { answer, beside, DONE, onPhoto, redOf } from "./stand-in.mjs";

onPhoto((rgb) => {
  const report = JSON.stringify({
    env: { ...process.env },
    argv: process.argv.slice(2),
    execArgv: process.execArgv,
    bytes: rgb.length,
    sha256: createHash("sha256").update(rgb).digest("hex"),
  });
  writeFileSync(beside("report.json"), report);
  process.stderr.write(`${report}\n`);
  answer(DONE, redOf(rgb));
});
