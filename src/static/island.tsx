import type { ComponentType } from "react";

/** Keep the full HTML, including tables, but serialize props only for interactive controls. */
export function island<P extends object>(name: string, Component: ComponentType<P>) {
  return function Control(props: P) {
    const Tag = name === "CountUp" ? "span" : "div";
    return (
      <Tag style={{ display: "contents" }} data-control={name} data-props={JSON.stringify(props)}>
        <Component {...props} />
      </Tag>
    );
  };
}
