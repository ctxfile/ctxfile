import typescript from "typescript-eslint";

export default typescript.config(...typescript.configs.recommended, {
  rules: { "@typescript-eslint/no-explicit-any": "error" }
});
