// A cut-out process that answers something that is not the expected line.
import { AREA, answer, onPhoto } from "./stand-in.mjs";

onPhoto(() => answer("this is not the line\n", Buffer.alloc(AREA)));
