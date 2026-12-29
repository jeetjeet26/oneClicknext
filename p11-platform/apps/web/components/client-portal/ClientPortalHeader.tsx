"use client";
import Link from "next/link";
import { Star, TrendingUp } from "lucide-react";
import { portalProducts, legacyPortalProducts, type PortalProduct } from "@/utils/client-portal/products";
import { useState } from "react";
import { LogOut } from "lucide-react";
import { P11Logo } from "@/components/ui/P11Logo";
import { portalNavigation } from "@/components/layout/navigation";
import { signOut } from "@/app/auth/actions";

/**
 * Only an https image or a file on this site can stand in for the logo. Control characters and
 * backslashes are refused before parsing, because browsers drop or rewrite them.
 */
export function safeLogo(url?: string | null): string | null {
  if (!url || url.includes("\\") || Array.from(url).some((c) => c < " " || c === "\x7f")) return null;
  const value = url.trim();
  if (value.startsWith("/")) return value.includes("//") ? null : value;
  if (!/^https:\/\/[^/]/i.test(value)) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password ? parsed.href : null;
  } catch {
    return null;
  }
}

export function ClientPortalHeader({
  brandName,
  brandLogoUrl,
  view,
  products = legacyPortalProducts,
  name,
  hasConversations,
  href,
}: {
  /** Agency name shown in place of P11 branding. */
  brandName?: string | null;
  /** Agency logo: an https address or a path on this site. */
  brandLogoUrl?: string | null;
  view: string;
  products?: PortalProduct[];
  name?: string;
  hasConversations: boolean;
  href: (path: string) => string;
}) {
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState("");
  const brand = brandName?.trim();
  const logo = safeLogo(brandLogoUrl);
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  return (
    <>
      <header className="portal-header">
        <Link
          className="console-brand p-0!"
          href={href("/client")}
          aria-label={brand ? `${brand} client home` : "P11 client home"}
        >
          {logo && logo !== failedLogo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={logo}
              alt=""
              referrerPolicy="no-referrer"
              className="h-11 w-auto max-w-32 shrink-0 object-contain"
              onError={() => setFailedLogo(logo)}
            />
          ) : brand ? (
            <span
              aria-hidden="true"
              className="grid size-11 shrink-0 place-items-center rounded-full border border-slate-300 text-base font-semibold"
            >
              {Array.from(brand)[0].toUpperCase()}
            </span>
          ) : (
            <P11Logo />
          )}
          <span>
            <strong>{brand || "Client workspace"}</strong>
            <span className="console-brand-caption">Property insights</span>
          </span>
        </Link>
        <nav aria-label="Client navigation" className="portal-nav">
          {[...portalNavigation, ...portalProducts.filter(p => ["marketvision", "reviewflow"].includes(p.id)).map(p => ({ href: p.href, label: p.id === "marketvision" ? "Market" : "Reviews", icon: p.id === "marketvision" ? TrendingUp : Star }))]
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
            <small>{brand ? "Your client workspace" : "Your P11 workspace"}</small>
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
