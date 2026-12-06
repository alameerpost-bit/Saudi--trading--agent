export function cleanEnvKey(value) {
  const cleaned = String(value ?? '').trim().replace(/^(['"])(.*)\\1$/s, '$2').trim();
  return cleaned || undefined;
}
