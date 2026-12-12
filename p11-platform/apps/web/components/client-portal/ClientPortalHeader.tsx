"use client";
import Link from "next/link";
import { BarChart3 } from "lucide-react";
import { portalProducts, legacyPortalProducts, type PortalProduct } from "@/utils/client-portal/products";
import { useState } from "react";
import { LogOut } from "lucide-react";
import { P11Logo } from "@/components/ui/P11Logo";
import { portalNavigation } from "@/components/layout/navigation";
import { signOut } from "@/app/auth/actions";

export function ClientPortalHeader({
  view,
  products = legacyPortalProducts,
  name,
  hasConversations,
  href,
}: {
  view: string;
  products?: PortalProduct[];
  name?: string;
  hasConversations: boolean;
  href: (path: string) => string;
}) {
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState("");
  return (
    <>
      <header className="portal-header">
        <Link
          className="console-brand p-0!"
          href={href("/client")}
          aria-label="P11 client home"
        >
          <P11Logo />
          <span>
            <strong>Client workspace</strong>
            <span className="console-brand-caption">Property insights</span>
          </span>
        </Link>
        <nav aria-label="Client navigation" className="portal-nav">
          {[...portalNavigation, ...portalProducts.filter(p => ["marketvision", "reviewflow"].includes(p.id)).map(p => ({ href: p.href, label: p.id === "marketvision" ? "Market" : "Reviews", icon: BarChart3 }))]
            .filter(item => !["/client/performance", "/client/reports"].includes(item.href) || products.includes("reporting"))
            .filter(item => !["/client/marketvision", "/client/reviewflow"].includes(item.href) || products.some(p => item.href === "/client/" + p))
            .filter(
              (item) =>
                item.href !== "/client/conversations" || (hasConversations && products.includes("lumaleasing")),
            )
            .map((item) => {
              const active =
                item.href ===
                (view === "overview" ? "/client" : view === "insights" ? "/client/performance" : "/client/" + view);
              return (
                <Link
                  key={item.href}
                  href={href(item.href)}
                  aria-current={active ? "page" : undefined}
                  className={active ? "is-active" : ""}
                >
                  <item.icon size={15} aria-hidden="true" />
                  {item.label}
                </Link>
              );
            })}
        </nav>
        <div className="portal-account">
          <span className="hidden sm:block">
            <strong>{name ?? "Client workspace"}</strong>
            <small>Your P11 workspace</small>
          </span>
          <Link className="text-sm underline" href="/account/security">Account</Link>
          <button
            className="console-action border-0! p-2!"
            aria-label="Sign out"
            disabled={signingOut}
            onClick={() => {
              setSigningOut(true);
              setError("");
              void signOut().catch(() => {
                setSigningOut(false);
                setError("Sign-out could not be confirmed. Please try again.");
              });
            }}
          >
            <LogOut size={17} />
          </button>
        </div>
      </header>
      {["performance", "insights"].includes(view) && <nav aria-label="Results sections" className="workspace-tabs portal-results-nav">
        <Link href={href('/client/performance')} aria-current={view === 'performance' ? 'page' : undefined}>Performance</Link>
        <Link href={href('/client/insights')} aria-current={view === 'insights' ? 'page' : undefined}>Changes<span className="hidden sm:inline"> &amp; explanations</span></Link>
      </nav>}
      {error && (
        <div role="alert" className="console-error mx-6 mt-4">
          {error}
        </div>
      )}
    </>
  );
}
