import { ZxcvbnFactory } from '@zxcvbn-ts/core';
import * as zxcvbnCommonPackage from '@zxcvbn-ts/language-common';
import * as zxcvbnEnPackage from '@zxcvbn-ts/language-en';
import type { PasswordLevel } from '@vigilante/shared';

const zxcvbnEngine = new ZxcvbnFactory({
  translations: zxcvbnEnPackage.translations,
  graphs: zxcvbnCommonPackage.adjacencyGraphs,
  dictionary: {
    ...zxcvbnCommonPackage.dictionary,
    ...zxcvbnEnPackage.dictionary,
  },
});

export interface PasswordStrengthResult {
  level: PasswordLevel;
  label: string;
  progress: number;
  color: string;
  tip: string;
  submittable: boolean;
}

export function evaluatePasswordStrength(
  password: string,
  userInputs: string[] = [],
): PasswordStrengthResult {
  if (!password) {
    return {
      level: 'empty',
      label: 'Enter a password',
      progress: 0,
      color: '#3F3421',
      tip: 'Use at least 12 characters with mixed words or symbols.',
      submittable: false,
    };
  }

  const result = zxcvbnEngine.check(password, userInputs);
  const firstSuggestion = result.feedback.suggestions[0];
  const warning = result.feedback.warning;

  if (result.score <= 1 || password.length < 8) {
    return {
      level: 'weak',
      label: 'Weak',
      progress: 1 / 3,
      color: '#E05A5A',
      tip:
        warning ||
        firstSuggestion ||
        'Add more uncommon words or length (minimum 8 characters, avoid common phrases).',
      submittable: false,
    };
  }

  if (result.score === 2) {
    return {
      level: 'not_bad',
      label: 'Not bad',
      progress: 2 / 3,
      color: '#F5A642',
      tip:
        firstSuggestion ||
        'Add another unrelated word or symbol to reach Strong obsidian-gold security.',
      submittable: true,
    };
  }

  return {
    level: 'strong',
    label: 'Strong',
    progress: 1,
    color: '#FFD07B',
    tip: 'Strong passphrase — ready for Vigilante.',
    submittable: true,
  };
}
