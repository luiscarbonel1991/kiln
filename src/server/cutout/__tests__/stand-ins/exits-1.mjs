// A cut-out process that ends with an error code and no answer.
import { onPhoto } from "./stand-in.mjs";

onPhoto(() => process.exit(1));
