import { processDocuments, type Document } from "./documents.ts";

export function summary(documents: Document[]) {
  return [...processDocuments(documents)].map(([category, group]) => ({
    category,
    count: group.length,
  }));
}
