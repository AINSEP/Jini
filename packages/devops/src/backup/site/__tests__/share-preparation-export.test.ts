import { expect, it } from 'vitest';
import * as preparation from '@jini-ai/devops/backup/site/share-preparation';

it('exports the site copy ID initializer through share preparation', () => {
  expect(preparation).toHaveProperty('ensureSiteCopyId', expect.any(Function));
});
