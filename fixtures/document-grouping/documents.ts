export type Document = { title: string; category: string };

export function processDocuments(documents: Document[]) {
  const groups = new Map<string, Document[]>();
  for (const document of documents) {
    const group = groups.get(document.category) ?? [];
    group.push(document);
    groups.set(document.category, group);
  }
  return groups;
}
