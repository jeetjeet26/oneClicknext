import { createServiceClient } from "@/utils/supabase/admin";
import { label } from "@/utils/format/display";
import { clientScope, PortalError } from "./server";
import { visibleProducts } from "./products";

const pageSize = 20;
export async function readClientProduct(
  actor: string,
  product: "marketvision" | "reviewflow",
  query: { propertyId?: string; productPage?: string } = {},
) {
  const scope = await clientScope(actor);
  if (!visibleProducts(scope).includes(product))
    throw new PortalError("This product is not available to your account.", 403);
  const ids = scope.properties.map((p) => p.id);
  if (query.propertyId && !ids.includes(query.propertyId))
    throw new PortalError("This property is unavailable. Return to your properties.", 403);
  const selected = query.propertyId ? [query.propertyId] : ids;
  const requested = Number(query.productPage);
  const page = Number.isSafeInteger(requested) && requested > 0 && requested <= 100000 ? requested : 1;
  const first = (page - 1) * pageSize;
  const db = createServiceClient();
  // Only public fields from the selected, authorized properties. A second order keeps page boundaries stable.
  const result = !selected.length
    ? { data: [], count: 0, error: null }
    : product === "marketvision"
      ? await db
          .from("competitors")
          .select("id,property_id,name,address,last_scraped_at", { count: "exact" })
          .in("property_id", selected)
          .eq("is_active", true)
          .order("name")
          .order("id")
          .range(first, first + pageSize - 1)
      : await db
          .from("reviews")
          .select("id,property_id,platform,rating,review_text,review_date", { count: "exact" })
          .in("property_id", selected)
          .order("review_date", { ascending: false, nullsFirst: false })
          .order("id")
          .range(first, first + pageSize - 1);
  if (result.error || result.count === null)
    throw new PortalError("This product could not be loaded. Please try again.");
  const current = await clientScope(actor);
  if (
    current.orgId !== scope.orgId ||
    current.revision !== scope.revision ||
    JSON.stringify(current.properties) !== JSON.stringify(scope.properties) ||
    !visibleProducts(current).includes(product)
  )
    throw new PortalError("Your access changed. Refresh to continue.", 409);
  return {
    name: scope.name,
    products: visibleProducts(scope),
    properties: scope.properties.map((p) => ({ id: p.id, name: p.name })),
    product,
    propertyId: query.propertyId ?? "",
    page,
    first,
    total: result.count,
    rows: (result.data ?? []).map((row) => ({
      id: row.id,
      propertyId: row.property_id,
      property: scope.properties.find((p) => p.id === row.property_id)?.name ?? "Property",
      title:
        "name" in row
          ? row.name
          : `${label(row.platform)} · ${row.rating == null ? "No rating" : `${row.rating} out of 5`}`,
      detail: "address" in row ? row.address : row.review_text,
      date: "last_scraped_at" in row ? row.last_scraped_at : row.review_date,
    })),
  };
}
