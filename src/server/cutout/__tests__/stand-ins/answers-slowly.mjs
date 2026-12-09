// A cut-out process that works, but takes its time.
import { answer, DONE, onPhoto, redOf } from "./stand-in.mjs";

onPhoto((rgb) => {
  setTimeout(() => answer(DONE, redOf(rgb)), 600);
});
