// A cut-out process whose answer is cut short: the line, then ten bytes
// where 1,048,576 are due.
import { answer, DONE, onPhoto } from "./stand-in.mjs";

onPhoto(() => answer(DONE, Buffer.alloc(10)));
