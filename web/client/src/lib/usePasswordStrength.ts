import { useEffect, useMemo, useState } from 'react';
import type { evaluatePasswordStrength, PasswordStrengthResult } from './passwordStrength';

const EMPTY: PasswordStrengthResult = {
  level: 'empty',
  label: 'Enter a password',
  progress: 0,
  color: '#4A4F5A',
  tip: 'Use at least 12 characters with mixed words or symbols.',
  submittable: false,
};

let loaded: typeof evaluatePasswordStrength | null = null;

/** The checker's word lists are most of the app's size, so they load when someone starts typing a password. */
export function usePasswordStrength(password: string, userInputs: string[] = []): PasswordStrengthResult {
  const [check, setCheck] = useState(() => loaded);
  const [failed, setFailed] = useState(false);
  const typed = password.length > 0;

  useEffect(() => {
    if (!typed || check) return undefined;
    let cancelled = false;
    import('./passwordStrength').then(
      (m) => {
        loaded = m.evaluatePasswordStrength;
        if (!cancelled) setCheck(() => loaded);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [typed, check]);

  const inputs = userInputs.join('\n');
  return useMemo(() => {
    if (!typed) return EMPTY;
    if (check) return check(password, inputs.split('\n'));
    return failed
      ? { ...EMPTY, label: 'Couldn’t check', tip: 'The password checker didn’t load. Check your connection, then reload the page.' }
      : { ...EMPTY, label: 'Checking', tip: 'One moment.' };
  }, [typed, check, failed, password, inputs]);
}
