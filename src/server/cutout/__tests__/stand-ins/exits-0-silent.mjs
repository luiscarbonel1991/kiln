// A cut-out process that ends cleanly, having answered nothing.
import { onPhoto } from "./stand-in.mjs";

onPhoto(() => process.exit(0));
