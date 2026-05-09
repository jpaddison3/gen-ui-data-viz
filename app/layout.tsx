import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Claude AG-UI A2UI Chatbot",
  description: "A scaffolded Claude agent chatbot with AG-UI streaming, memory, web search, and A2UI rendering."
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
