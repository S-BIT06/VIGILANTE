import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import { ZxcvbnFactory } from '@zxcvbn-ts/core';
import * as zxcvbnCommonPackage from '@zxcvbn-ts/language-common';
import * as zxcvbnEnPackage from '@zxcvbn-ts/language-en';

const zxcvbnEngine = new ZxcvbnFactory({
  translations: zxcvbnEnPackage.translations,
  graphs: zxcvbnCommonPackage.adjacencyGraphs,
  dictionary: {
    ...zxcvbnCommonPackage.dictionary,
    ...zxcvbnEnPackage.dictionary,
  },
});

export function isPasswordAcceptable(
  password: string,
  userInputs: string[] = [],
): {
  ok: boolean;
  reason?: string;
} {
  if (password.length < 8) {
    return { ok: false, reason: 'Password must be at least 8 characters long.' };
  }
  const res = zxcvbnEngine.check(password, userInputs);
  if (res.score <= 1) {
    return {
      ok: false,
      reason:
        res.feedback.warning ||
        res.feedback.suggestions[0] ||
        'Password is too predictable. Please choose a stronger password.',
    };
  }
  return { ok: true };
}

export async function hashPassword(password: string): Promise<string> {
  return argon2Hash(password, {
    algorithm: 2, // Argon2id
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
}

export async function verifyPassword(storedHash: string, candidate: string): Promise<boolean> {
  try {
    return await argon2Verify(storedHash, candidate);
  } catch {
    return false;
  }
}
