import { useSignal } from "./use-signal.js";
import { resource } from "../store/resources.js";

export const useResource = (path) => useSignal(resource(path));
