// A cut-out process ended by another signal its parent did not send.
import { onPhoto } from "./stand-in.mjs";

onPhoto(() => process.kill(process.pid, "SIGTERM"));
