"use client";
import { portalProducts, visibleProducts, type PortalProduct } from "@/utils/client-portal/products";
import type { AccessAccount, AccessInvitation, AccessRoster } from "@/utils/client-portal/contracts";

function pages(products: PortalProduct[]) {
  return [
    "Home",
    "Properties",
    ...portalProducts.flatMap((product) => {
      if (!products.includes(product.id)) return [];
      switch (product.id) {
        case "reporting":
          return ["Results", "Reports"];
        case "lumaleasing":
          return ["Conversations (where configured)"];
        case "marketvision":
          return ["Market"];
        case "reviewflow":
          return ["Reviews"];
      }
    }),
  ].join(" · ");
}

/** A read-only preview. Only submitting the parent form can grant access. */
export function ClientProductAccess({
  name,
  email,
  current,
  properties,
  products,
  directory,
}: {
  name: string;
  email: string;
  current?: AccessAccount | AccessInvitation;
  properties: string[];
  products: PortalProduct[];
  directory: AccessRoster["properties"];
}) {
  const names = (ids: string[]) =>
    ids.map((id) => directory.find((p) => p.id === id)?.name ?? "Unavailable property").join(", ") ||
    "Choose at least one property";
  return (
    <section
      aria-label="Portal preview"
      className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm break-words"
    >
      <h3 className="font-semibold">Portal preview for {name.trim() || "your client"}</h3>
      <p>{email.trim() || "Enter the recipient’s email"}</p>
      {current && (
        <div>
          <p className="font-medium">Current access</p>
          {current.status === "revoked" ? (
            <p>Access removed</p>
          ) : (
            <>
              <p>{names(current.properties)}</p>
              <p>{pages(visibleProducts(current))}</p>
            </>
          )}
        </div>
      )}
      <div aria-live="polite">
        <p className="font-medium">After saving</p>
        <p>{names(properties)}</p>
        <p>{pages(products)}</p>
        {!products.length && (
          <p className="mt-2 text-amber-900">Only basic property details will be visible.</p>
        )}
      </div>
      <p className="text-slate-600">
        This preview shows read-only pages across the selected properties. Nothing changes until you save.
      </p>
    </section>
  );
}
