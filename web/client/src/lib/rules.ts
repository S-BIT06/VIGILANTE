/** What each SonarQube rule means, in words. The code stays visible next to it. */
const MEANING: Record<string, string> = {
  S1128: 'Remove unused imports',
  S1481: 'Remove unused variables',
  S1854: 'Remove assignments that are never read',
  S6582: 'Use optional chaining',
  S6557: 'Use startsWith and endsWith',
};
const LANGUAGE: Record<string, string> = { typescript: 'TypeScript', javascript: 'JavaScript', python: 'Python' };

export const ruleCode = (rule: string) => rule.split(':').pop() ?? rule;
export const ruleMeaning = (rule: string) => MEANING[ruleCode(rule)] ?? rule;
export const ruleLanguage = (rule: string) => LANGUAGE[rule.split(':')[0]] ?? rule.split(':')[0];

/** Rules grouped by language, in the order they were given. */
export function rulesByLanguage(rules: readonly string[]): Array<[string, string[]]> {
  const groups = new Map<string, string[]>();
  for (const r of rules) groups.set(ruleLanguage(r), [...(groups.get(ruleLanguage(r)) ?? []), r]);
  return [...groups];
}
