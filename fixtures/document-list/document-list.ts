export function heading(documents: string[], layout: "classic" | "modern") {
  return layout === "modern" ? "Your documents" : "Documents";
}
