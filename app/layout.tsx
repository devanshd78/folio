import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "Folio · Document workspace",
  description:
    "Ask questions across your private documents and inspect the evidence.",
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
