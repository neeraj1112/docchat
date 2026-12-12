import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "DocChat: ask your documents",
  description: "Upload your documents and ask questions. Every answer shows its source.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
