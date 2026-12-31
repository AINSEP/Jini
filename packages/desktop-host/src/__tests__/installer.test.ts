import { expect, it } from 'vitest';
import { desktopInstallerSettings } from '../installer.js';

const host = { appId: 'example.desktop', productName: 'Example' };

it('opts out of automatic signing on both platforms and explains the missing settings', () => {
  const { config, messages } = desktopInstallerSettings(host);
  expect(config.mac).toMatchObject({ target: ['dmg', 'zip'], identity: null, notarize: false });
  expect(config.win).toMatchObject({ target: ['nsis'], signExecutable: false });
  expect(config.win).not.toHaveProperty('signtoolOptions');
  expect(messages.join(' ')).toMatch(/mac.identity.*win.certificateFile/);
});

it('keeps platform signing independent', () => {
  const { config, messages } = desktopInstallerSettings({
    ...host, mac: { identity: 'Developer ID Application', notarize: true }, win: { certificateFile: ' ' },
  });
  expect(config.mac).toMatchObject({ identity: 'Developer ID Application', notarize: true, forceCodeSigning: true });
  expect(config.win.signExecutable).toBe(false);
  expect(messages).toHaveLength(1);
});

it('passes certificate settings only to the builder', () => {
  const win = { certificateFile: 'sign.pfx', certificatePassword: 'test-value' };
  const { config, messages } = desktopInstallerSettings({ ...host, win });
  expect(config.win).toMatchObject({ signExecutable: true, forceCodeSigning: true, signtoolOptions: win });
  expect(config.mac.identity).toBeNull();
  expect(messages.join(' ')).not.toContain(win.certificatePassword);
});
