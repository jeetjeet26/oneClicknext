"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import type { readClientProduct } from "@/utils/client-portal/product-data";
import { portalProducts } from "@/utils/client-portal/products";
import { clientPortalHref } from "@/utils/client-portal/navigation";
import { ClientPortalHeader } from "./ClientPortalHeader";

export function ClientProductView({
  data,
  hasConversations,
}: {
  data: Awaited<ReturnType<typeof readClientProduct>>;
  hasConversations: boolean;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const product = portalProducts.find((p) => p.id === data.product)!;
  const market = data.product === "marketvision";
  const title = market ? "Market" : "Reviews";
  const href = (path: string, changes?: Record<string, string>) => clientPortalHref(path, params, changes);
  const page = (n: number) => href(product.href, { productPage: String(n) });
  return (
    <div className="console-shell portal-shell min-h-dvh">
      <a href="#client-content" className="sr-only focus:not-sr-only">
        Skip to content
      </a>
      <ClientPortalHeader
        view={data.product}
        name={data.name}
        products={data.products}
        hasConversations={hasConversations}
        href={href}
      />
      <main id="client-content" className="portal-main">
        <div className="portal-page-heading">
          <div>
            <p className="console-kicker">
              {data.properties.find((p) => p.id === data.propertyId)?.name ?? "All properties"}
            </p>
            <h1>{title}</h1>
            <p>
              {market ? "Currently tracked competitors and their latest update" : "All reviews, newest first"}
            </p>
          </div>
          <label className="console-field-label">
            Property
            <select
              value={data.propertyId}
              onChange={(e) => router.push(href(product.href, { propertyId: e.target.value }))}
            >
              <option value="">All properties</option>
              {data.properties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {data.rows.length > 0 ? (
          <>
            <p className="console-muted mb-4" role="status">
              Showing {data.first + 1}–{data.first + data.rows.length} of {data.total}{" "}
              {market ? "competitors" : "reviews"}
            </p>
            <div className="grid gap-4 md:grid-cols-2">
              {data.rows.map((row) => (
                <article className="console-panel min-w-0 break-words p-6" key={row.id}>
                  <p className="console-kicker">{row.property}</p>
                  <h2 className="text-lg font-semibold">{row.title}</h2>
                  <p className="mt-3 whitespace-pre-wrap text-sm text-slate-600">
                    {row.detail || "No details yet."}
                  </p>
                  <p className="console-muted mt-4">
                    {row.date
                      ? (market ? "Updated " : "") +
                        new Date(row.date).toLocaleDateString("en-US", {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                        })
                      : market
                        ? "Not updated yet"
                        : "Date unavailable"}
                  </p>
                </article>
              ))}
            </div>
            <nav aria-label={title + " pages"} className="mt-5 flex flex-wrap gap-3">
              {data.page > 1 && (
                <Link className="console-action" href={page(data.page - 1)}>
                  Previous page
                </Link>
              )}
              {data.first + data.rows.length < data.total && (
                <Link className="console-action" href={page(data.page + 1)}>
                  Next page
                </Link>
              )}
            </nav>
          </>
        ) : data.page > 1 ? (
          <Link className="console-action" href={page(1)}>
            Return to first page
          </Link>
        ) : (
          <section className="console-panel console-empty">
            <h2>No {market ? "competitors" : "reviews"} to show yet</h2>
            <p>Your team’s updates will appear here when available.</p>
          </section>
        )}
      </main>
    </div>
  );
}
