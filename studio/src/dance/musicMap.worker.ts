import { analyseMusic, type Samples } from "./musicMap";

self.onmessage = (event: MessageEvent<Samples>) => {
  self.postMessage(analyseMusic(event.data));
};
