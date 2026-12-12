import Link from "next/link";
import { readClientProduct } from "@/utils/client-portal/product-data";
import { ClientProductView } from "./ClientProductView";

export async function ClientProduct({
  actor,
  product,
  query,
  hasConversations,
}: {
  actor: string;
  product: "marketvision" | "reviewflow";
  query: { propertyId?: string; productPage?: string };
  hasConversations: boolean;
}) {
  let data;
  try {
    data = await readClientProduct(actor, product, query);
  } catch {
    return (
      <main className="portal-main">
        <h1 className="text-xl font-semibold">This view is unavailable</h1>
        <p className="my-4">Check your assigned properties or try loading this page again.</p>
        <Link className="console-action" href="/client/properties">
          Return to properties
        </Link>
      </main>
    );
  }
  return <ClientProductView data={data} hasConversations={hasConversations} />;
}
