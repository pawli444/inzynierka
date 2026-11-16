/** These two approved template names contain placeholders, not runtime secrets. */
export function isPrivateEnvPath(path: string): boolean {
  const name = path.split('/').at(-1) ?? '';
  return (
    /^\.env(?:\..+)?$/.test(name) && !['.env.example', '.env.production.example'].includes(name)
  );
}
