/** Required and optional fields of an API argument record. */
export type RequiredArgs<T> = Pick<T, {
  [K in keyof T]-?: {} extends Pick<T, K> ? never : K
}[keyof T]>;
export type OptionalArgs<T> = Pick<T, Exclude<keyof T, keyof RequiredArgs<T>>>;
