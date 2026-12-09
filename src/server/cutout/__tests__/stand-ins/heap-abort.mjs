// A cut-out process that ends as Node does when its JavaScript heap is
// full: V8's last line on stderr, then the exit code of an abort (134). It
// does not raise SIGABRT itself: on macOS that leaves a crash report behind
// on every run.
import { onPhoto } from "./stand-in.mjs";

onPhoto(() => {
  process.stderr.write(
    "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n",
    () => process.exit(134),
  );
});
