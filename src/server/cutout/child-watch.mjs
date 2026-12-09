// The cut-out process's watcher, on a thread of its own. The model's native
// load and run hold the main thread for seconds, and nothing of stdin is
// seen there until they return. This thread reads the same descriptor
// (nothing more is ever sent on it once the photo is in), and when the
// parent's end of the line ends or closes, it kills the whole process: an
// exit asked for from a worker would end the worker only.
//
// It is handed the descriptor's number and nothing else. An error of its
// own (a descriptor it cannot open or read) only stops the watching: a
// healthy cut-out is left alone, and the main thread still sees the line's
// end whenever it is free.
import { Socket } from "node:net";
import { workerData } from "node:worker_threads";

let watching = true;

const gone = () => {
  if (watching) process.kill(process.pid, "SIGKILL");
};
const unwatched = () => {
  watching = false;
};

const line = new Socket({ fd: workerData.fd, readable: true, writable: false });
line.on("error", unwatched);
line.on("end", gone);
line.on("close", gone);
line.resume();
