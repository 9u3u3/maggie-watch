import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "MaggieWatch — Watch Together",
  description: "Stream a local movie and watch it in sync with friends.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
