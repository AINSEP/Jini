---
'@jini-ai/provider-plugins': minor
---

`openAppTrace` records one row per process start in its trace file (application version, OS,
architecture, processor and computer model, memory, Node and Electron versions, start and clean
stop), and each row written afterwards carries that launch's id. No computer name, user name,
serial number or path is stored. New options: `appVersion`, and `windowsRoot` for a
computer where Windows is not in `C:\Windows` (used to read the computer model).
