// A cut-out process whose runtime could not allocate what the model needs,
// and says so.
import { answer, onPhoto } from "./stand-in.mjs";

onPhoto(() => answer({ failed: "memory" }));
