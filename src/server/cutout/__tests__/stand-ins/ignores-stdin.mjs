// A cut-out process that ends at once, before it has read its photo: the
// parent is left writing to a closed pipe.
import { note } from "./stand-in.mjs";

note("start");
process.exit(0);
