export function cleanEnvKey(value) {
  const cleaned = String(value ?? '').trim().replace(/^(['"])([\\s\\S]*)\\1$/, '$2').trim();
  return cleaned || undefined;
}
