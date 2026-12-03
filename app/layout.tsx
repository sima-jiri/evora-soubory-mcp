import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Evora Soubory MCP",
  description: "MCP konektor ke složkám na firemním serveru skupiny Evora",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="cs">
      <body>{children}</body>
    </html>
  );
}
