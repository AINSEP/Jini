const domainLabel = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const domainPattern = new RegExp('^' + domainLabel + '(?:\\.' + domainLabel + ')*$', 'iu');
const tls = { minVersion: 'TLSv1.2', rejectUnauthorized: true };

function hostname(value) {
  return typeof value === 'string' && value.length <= 253 && domainPattern.test(value);
}

export function mailboxAddress(value) {
  // Keep envelope and header recipients to a single unambiguous mailbox.
  if (typeof value !== 'string' || value.length > 128) return undefined;
  const [local, domain, extra] = value.split('@');
  if (extra !== undefined || !/^[\w+.-]{1,64}$/u.test(local)) return undefined;
  if (/(^\.|\.\.|\.$)/u.test(local) || !hostname(domain) || !domain.includes('.')) return undefined;
  return local + '@' + domain.toLowerCase();
}

function credentialField(value, maximum) {
  return typeof value === 'string' && value.length >= 1 && value.length <= maximum && !/[\u0000-\u001f\u007f]/u.test(value);
}

function serverOptions(value, defaultPort) {
  const { host, user, password, port = defaultPort } = value ?? {};
  // Hostnames and authentication fields go straight to the native transport.
  if (!hostname(host) || !credentialField(user, 254) || !credentialField(password, 512)) {
    throw new Error('Invalid mail server credentials.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid mail server port.');
  return { host, port, auth: { user, pass: password }, tls };
}

function senderHeaders({ fromName, defaultSubject }) {
  if (fromName !== undefined && !credentialField(fromName, 120)) throw new Error('Invalid sender name.');
  if (defaultSubject !== undefined && !credentialField(defaultSubject, 180)) throw new Error('Invalid default subject.');
  return {
    ...(fromName === undefined ? {} : { fromName }),
    ...(defaultSubject === undefined ? {} : { defaultSubject }),
  };
}

export function emailCredential(serialized) {
  try {
    const value = JSON.parse(serialized);
    const address = mailboxAddress(value?.address);
    // The authentication service names the trusted verifier in incoming headers.
    if (!address || !hostname(value.authservId)) throw new Error('Invalid inbox identity.');
    const secure = value.smtp?.security === 'tls';
    // Port 587 must negotiate TLS before any credentials or message are sent.
    if (!secure && value.smtp?.security !== 'starttls') throw new Error('Invalid SMTP security mode.');
    return {
      address,
      ...senderHeaders(value),
      authservId: value.authservId.toLowerCase(),
      imap: serverOptions(value.imap, 993),
      smtp: { ...serverOptions(value.smtp, secure ? 465 : 587), secure, requireTLS: !secure },
    };
  } catch {
    // Neither parser nor driver errors may reveal credential material.
    throw new Error('Invalid email account configuration.');
  }
}
