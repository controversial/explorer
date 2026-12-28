type RuleModule = import('eslint').Rule.RuleModule;
type RulesRecord = import('eslint/config').Config['rules'];

declare module 'eslint-plugin-jsx-a11y' {
  const rules: Record<string, import('eslint').Rule.RuleModule>;
  const flatConfigs: {
    recommended: { rules: RulesRecord };
  };
  export { rules, flatConfigs };
}
