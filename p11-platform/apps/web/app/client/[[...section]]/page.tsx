import { ClientProduct } from "@/components/client-portal/ClientProduct";
import { clientScope, clientLumaProperties, portalActor } from "@/utils/client-portal/server";
import { visibleProducts } from "@/utils/client-portal/products";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ClientPortal } from "@/components/client-portal/ClientPortal";
import { ClientConversations } from "@/components/client-portal/ClientConversations";
export default async function ClientPage({
  params,
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
  params: Promise<{ section?: string[] }>;
}) {
  const { section = [] } = await params;
  if (
    section.length > 1 ||
    (section.length === 1 &&
      !["performance", "properties", "reports", "conversations", "marketvision", "reviewflow"].includes(
        section[0],
      ))
  )
    notFound();
  const actor = await portalActor();
  const scope = await clientScope(actor.id);
  const required = ["performance", "reports"].includes(section[0])
    ? "reporting"
    : section[0] === "conversations"
      ? "lumaleasing"
      : section[0];
  if (required && required !== "properties" && !visibleProducts(scope).some((p) => p === required))
    notFound();
  if (section[0] === "marketvision" || section[0] === "reviewflow") {
    const { propertyId, productPage } = await searchParams;
    if (Array.isArray(propertyId) || Array.isArray(productPage)) return notFound();
    return (
      <Suspense
        fallback={
          <p role="status" className="p-6">
            Loading {section[0] === "marketvision" ? "competitors" : "reviews"}…
          </p>
        }
      >
        <ClientProduct
          actor={actor.id}
          product={section[0]}
          query={{ propertyId, productPage }}
          hasConversations={(await clientLumaProperties(scope)).some(
            (p) => !propertyId || p.id === propertyId,
          )}
        />
      </Suspense>
    );
  }
  return (
    <Suspense
      fallback={
        <div className="min-h-dvh bg-slate-50 p-10 text-sm text-slate-500">Loading your workspace…</div>
      }
    >
      {section[0] === "conversations" ? (
        <ClientConversations brandName={scope.brandName} brandLogoUrl={scope.brandLogoUrl} />
      ) : (
        <ClientPortal
          view={section[0] ?? "overview"}
          products={visibleProducts(scope)}
          brandName={scope.brandName}
          brandLogoUrl={scope.brandLogoUrl}
        />
      )}
    </Suspense>
  );
}
