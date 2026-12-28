// Keep relative links on the current host. A leading double slash or backslash can change origin.
const localLink = /^\/(?![\/\\])[^\\\s\u0000-\u001f\u007f]*$/u;

export function hostEventLink(href) {
  return typeof href === 'string' && href.length <= 2048 && localLink.test(href) ? { href } : {};
}
