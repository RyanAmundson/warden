import { createRoot } from "react-dom/client";

export const mount = (element) => createRoot(document.body).render(element);
