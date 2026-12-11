import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import localFont from "next/font/local";
import "./globals.css";
import { ToastProvider } from "@/components/ui";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const p11Heading = localFont({
  src: "./fonts/InterTight-Variable.woff2",
  variable: "--font-p11-heading",
  weight: "100 900",
  display: "swap",
});

export const metadata: Metadata = {
  title: "P11 Console",
  icons: { icon: [{ url: "/branding/p11-icon.svg", type: "image/svg+xml" }] },
  description: "Unified platform for P11 autonomous agency products",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="light" style={{ colorScheme: "light" }}>
      <body
        className={`${geistSans.variable} ${geistMono.variable} ${p11Heading.variable} antialiased`}
      >
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  );
}
