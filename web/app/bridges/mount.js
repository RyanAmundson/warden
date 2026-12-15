import { createRoot } from "react-dom/client";

export const mount = (element) => createRoot(document.getElementById("app")).render(element);
