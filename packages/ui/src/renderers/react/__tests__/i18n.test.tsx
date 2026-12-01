import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useT } from '../i18n.js';

function Greeting() {
  const t = useT();
  return <p>{t('Hello, {name}!', { name: 'Ada' })}</p>;
}

describe('default useT', () => {
  it('passes the key straight through with no provider mounted', () => {
    render(<Greeting />);
    expect(screen.getByText('Hello, Ada!')).toBeInTheDocument();
  });

  it('leaves a placeholder literally in place when the vars map does not supply that name', () => {
    function Incomplete() {
      const t = useT();
      return <p>{t('Hi {name}, you have {count} new messages', { name: 'Ada' })}</p>;
    }
    render(<Incomplete />);
    expect(screen.getByText('Hi Ada, you have {count} new messages')).toBeInTheDocument();
  });
});
