// A cut-out process that works after a moment, long enough for a second one
// to be seen starting beside it, if one ever did. Its start and end are
// noted beside the model path, as every stand-in's are.
import { answer, DONE, onPhoto, redOf } from "./stand-in.mjs";

onPhoto((rgb) => {
  setTimeout(() => answer(DONE, redOf(rgb)), 80);
});
