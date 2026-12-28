import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { I18nProvider } from '../../i18n/context.js';
import { NotificationCountBadge } from '../index.js';

it('is absent at zero and keeps the uncapped value in the spoken label', () => {
  const { container, rerender } = render(<NotificationCountBadge count={0} />);
  expect(container).toBeEmptyDOMElement();
  rerender(<NotificationCountBadge count={99} />);
  expect(screen.getByRole('img', { name: '99 notifications' })).toHaveTextContent(/^99$/);
  rerender(<NotificationCountBadge count={145} />);
  expect(screen.getByRole('img', { name: '145 notifications' })).toHaveTextContent(/^99\+$/);
  rerender(<NotificationCountBadge count={0} />);
  expect(container).toBeEmptyDOMElement();
});

it('uses the active message dictionary for the spoken count', () => {
  render(<I18nProvider initialLocale="es" dictionaries={{ es: { '{count} notification': '{count} aviso' } }}>
    <NotificationCountBadge count={1} />
  </I18nProvider>);
  expect(screen.getByRole('img', { name: '1 aviso' })).toHaveTextContent('1');
});
