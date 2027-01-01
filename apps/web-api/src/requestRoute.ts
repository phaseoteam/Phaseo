import { AsyncLocalStorage } from "node:async_hooks";

// Only the matched route template belongs here, never a URL or request parameters.
export const requestRoute = new AsyncLocalStorage<string>();
