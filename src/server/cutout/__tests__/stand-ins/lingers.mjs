// A cut-out process that answers in full and then does not end.
import { answer, DONE, onPhoto, redOf } from "./stand-in.mjs";

onPhoto((rgb) => answer(DONE, redOf(rgb), { stay: true }));
