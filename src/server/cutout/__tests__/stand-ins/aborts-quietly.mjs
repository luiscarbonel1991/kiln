// A cut-out process that ends with an abort's exit code and nothing about
// the heap on stderr: a crash, not the machine running out of memory.
import { onPhoto } from "./stand-in.mjs";

onPhoto(() => process.exit(134));
