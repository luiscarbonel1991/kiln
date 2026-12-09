// A cut-out process that works: the whole answer, at once.
import { answer, DONE, onPhoto, redOf } from "./stand-in.mjs";

onPhoto((rgb) => answer(DONE, redOf(rgb)));
