// A cut-out process ended by a SIGKILL its parent did not send, as the
// kernel's out-of-memory killer ends one.
import { onPhoto } from "./stand-in.mjs";

onPhoto(() => process.kill(process.pid, "SIGKILL"));
