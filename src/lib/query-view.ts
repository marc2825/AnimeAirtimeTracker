/** Mark a filterable section. The static browser build substitutes src/static/query-view.tsx. */
export function queryView<T>(component: T): T {
  return component;
}
