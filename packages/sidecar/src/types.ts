/** TCP port allocation inputs and results. */
/** Result of allocating a port: the chosen port and how it was chosen. */
export type PortAllocation = {
  port: number;
  source: "dynamic" | "forced";
};

/** Inputs for {@link allocatePort}. */
export type PortRequest = {
  host?: string;
  label?: string;
  port?: number | string | null;
  reserved?: Set<number>;
};
