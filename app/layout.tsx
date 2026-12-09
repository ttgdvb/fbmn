import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Việt Bắc Page Hub",
  description: "Quản lý Fanpage và phân quyền nhân viên trong một không gian riêng.",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="vi" suppressHydrationWarning>
      <body className="antialiased" suppressHydrationWarning>{children}</body>
    </html>
  );
}
