// Each delegated call gets a fresh run reference. Keep its model ID out of authorization
// and off the wire while concurrent calls on the same run can still be distinguished.
export const frontendCallIds = new WeakMap<object, string>();
