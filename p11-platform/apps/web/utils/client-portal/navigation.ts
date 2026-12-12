import { portalProducts, type PortalProduct } from "./products";

export function propertyDestination(products: PortalProduct[], hasConversations: boolean) {
  return (
    portalProducts.find((p) => products.includes(p.id) && (p.id !== "lumaleasing" || hasConversations))
      ?.href ?? "/client/properties"
  );
}

/** Keep the selected property and reporting period when moving between client screens. */
export function clientPortalHref(
  path: string,
  params: URLSearchParams | { toString(): string },
  change: Record<string, string> = {},
) {
  const query = new URLSearchParams(params.toString());
  query.delete("reportOffset");
  query.delete("productPage");
  for (const [key, value] of Object.entries(change)) {
    if (value) query.set(key, value);
    else query.delete(key);
  }
  return path + (query.size ? "?" + query.toString() : "");
}
