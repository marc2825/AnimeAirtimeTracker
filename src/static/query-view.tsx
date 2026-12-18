import { useState, type ReactNode } from "react";

/**
 * Next and the static publisher await the original component. For a shared filter URL,
 * the browser mounts it once with immutable parameters and suspends on its result.
 * Each navigation loads a new document, including when only the query string changes.
 */
export function queryView<P extends object>(load: (props: P) => Promise<ReactNode>) {
  return function BrowserView(props: P) {
    const [result] = useState(() => load(props));
    return <>{result}</>;
  };
}
