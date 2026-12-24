export function validateFirst(titles: string[]): string | null {
  for (const [index, title] of titles.entries()) {
    const trimmed = title.trim();
    if (!trimmed) return `Title ${index + 1} is required`;
    if (trimmed.length > 80) return `Title ${index + 1} is too long`;
  }
  return null;
}
