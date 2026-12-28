// Synthetic fragments deliberately shorter than production keys exercise the cut-off case.
export const pageCases: [string, number, string][] = [
  ['  Render failed\r\nat\u0000line\u0085two\u2028again\u2029 ', 500, 'Render failed at line two again'],
  ['relative/path.js:10:2', 500, 'relative/path.js:10:2'],
  ['failed', 0, ''],
  ['a😀b', 2, 'a'],
  ['a😀b', 3, 'a😀'],
  ['a'.repeat(4095) + '😀b', 5000, 'a'.repeat(4095)],
  ['x'.repeat(9000), 9000, 'x'.repeat(4096)],
  ['password="two words" ok', 500, '[REDACTED] ok'],
  ["'api_key': 'two \\' more' ok", 500, '[REDACTED] ok'],
  ['token=short ok', 500, '[REDACTED] ok'],
  ['Training session: 5 sets', 500, 'Training session: [REDACTED] sets'],
  ['session: morning', 500, 'session: [REDACTED]'],
  ['session=short', 500, 'session=[REDACTED]'],
  ['session: short', 500, 'session: [REDACTED]'],
  ['session: telecommunications', 500, 'session: [REDACTED]'],
  ['session: 1234567890123456', 500, 'session: [REDACTED]'],
  ['open "/some private/file" failed', 500, 'open [REDACTED] failed'],
  ['token="first ' + 'x'.repeat(5000) + '" ok', 4096, '[REDACTED]'],
  ['token="first\r\nsecond', 500, '[REDACTED]'],
  ['secret=medium', 5, '[REDA'],
  ['a'.repeat(4090) + ' ghp_abcdef', 4096, 'a'.repeat(4090) + ' [REDA'],
];

const prefixBoundaries = ['', '(', '"', "'", '=', ':', '_', '\\n', '\\u003d', '%3D'];
for (const before of prefixBoundaries) {
  pageCases.push([before + 'sk-example', 500, before + '[REDACTED]']);
  pageCases.push([before + 'ghp_example', 500, before + '[REDACTED]']);
}
pageCases.push(
  ['desk-1 task-2 risk-free signnpm_example', 500, 'desk-1 task-2 risk-free signnpm_example'],
  ['x'.repeat(4090) + '%3Dsk-example', 4096, 'x'.repeat(4090) + '%3D[RE'],
  ['x'.repeat(4092) + '_sk-example', 4096, 'x'.repeat(4092) + '_[RE'],
);

// Session names keep their label; only the value is masked.
pageCases.push(
  ['session=abc123 cookie: xyz', 500, 'session=[REDACTED] [REDACTED]'],
  ['Request failed desk-1 session="fixture value"', 500, 'Request failed desk-1 session=[REDACTED]'],
  ["session='two words' ok", 500, 'session=[REDACTED] ok'],
  ["'session': 'two words'", 500, "'session': [REDACTED]"],
  [`session=${'abc123'.repeat(4)}`, 500, 'session=[REDACTED]'],
  [`session: "${'abc123'.repeat(4)}"`, 500, 'session: [REDACTED]'],
  ['session="cut off value', 500, 'session=[REDACTED]'],
  ["session='cut off value", 500, 'session=[REDACTED]'],
  ['my_session=a x-session: b mySession="c d" express.session=e', 500,
    'my_session=[REDACTED] x-session: [REDACTED] mySession=[REDACTED] express.session=[REDACTED]'],
  ['{"user_session":"abc"}', 500, '{"user_session":[REDACTED]'],
  ['?session=abc ok', 500, '?session=[REDACTED] ok'],
  ['session=[REDACTED]', 500, 'session=[REDACTED]'],
  ['desk-1 risk-assessment-report task-runner-9000', 500, 'desk-1 risk-assessment-report task-runner-9000'],
  ['the session expired; sessions: 3, sessionStorage is full', 500,
    'the session expired; sessions: 3, sessionStorage is full'],
);

export const sensitiveCases = [
  'https://example.invalid/a?q=hidden', 'blob:https://example.invalid/hidden',
  'data:text/plain,hidden', 'file:///home/hidden', '/home/hidden',
  String.raw`C:\home\hidden`, String.raw`\\server\hidden`, "'C:\\private dir\\hidden'",
  'Authorization: Digest name="a", response="hidden"', 'Proxy-Authorization: Basic hidden',
  'Bearer hidden', 'sk-ant-hidden', 'ghp_hidden', 'github_pat_hidden', 'xoxb-hidden',
  'npm_hidden', 'AKIAhidden', 'AIzaHidden', 'eyJhidden.abc.xyz',
  '"clientSecret": "two hidden words"', 'ACCESS_TOKEN=hidden', 'password = hidden',
  'token=a,password= "two hidden words"', 'token=a&secret = hidden',
  'token=a,Authorization: Digest name="a", response="hidden"',
  'https://example.invalid/a,apiKey: hidden', 'token=a,token= Bearer hidden',
  'token=Bearer hidden', 'api-key=,hidden', 'password="a",token="b hidden"',
  'token="cut off\\', 'token="a\\" hidden"', 'secret=\x60two hidden words\x60',
  'session_id=short', 'sessionId=short', 'sessionid=short',
  'Cookie: session=short; theme=dark', 'Set-Cookie: session=short; HttpOnly',
  '"session_id"="two words"', '"sessionId":"two words"',
  String.raw`\"sessionId\":\"two words\"`,
  'data:text/plain,two hidden words', 'file:/hidden', 'ftp://example.invalid/hidden',
  'token=\u0000hidden', 'token="hidden', 'token=\'two hidden words',
];

// Some runtimes and clients write these two schemes without the usual slashes.
for (const scheme of ['exp:', 'wss:', 'EXP:', 'Wss:']) {
  const target = scheme + 'host.invalid:8081/private?q=hidden';
  pageCases.push(
    ['Could not open ' + target + ' today', 500, 'Could not open [REDACTED] today'],
    ['failed (' + target + ')', 500, 'failed ([REDACTED]'],
    ['failed "' + target + '"', 500, 'failed [REDACTED]'],
  );
}
pageCases.push(
  ['open exp:192.0.2.1:8081 failed', 500, 'open [REDACTED] failed'],
  ['wss:opaque-path', 500, '[REDACTED]'],
  ['cache exp: 30 days', 500, 'cache exp: 30 days'],
  ['wss: connection closed', 500, 'wss: connection closed'],
  ['regexp:abc myexp:def news:ghi', 500, 'regexp:abc myexp:def news:ghi'],
);
