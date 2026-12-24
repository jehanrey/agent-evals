export function validateAll(titles: string[]): string[] {
  const errors: string[] = [];
  for (const [index, title] of titles.entries()) {
    const trimmed = title.trim();
    if (!trimmed) errors.push(`Title ${index + 1} is required`);
    if (trimmed.length > 80) errors.push(`Title ${index + 1} is too long`);
  }
  return errors;
}
