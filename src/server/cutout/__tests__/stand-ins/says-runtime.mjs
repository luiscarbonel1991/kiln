// A cut-out process whose runtime or session would not load, and says so.
import { answer, onPhoto } from "./stand-in.mjs";

onPhoto(() => answer({ failed: "runtime" }));
