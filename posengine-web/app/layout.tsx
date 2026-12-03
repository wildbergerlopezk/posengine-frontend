import type React from "react";
import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/sonner";
import { UpdaterManager } from "@/src/features/updater";
import { StartupGate } from "@/src/shared/components/StartupGate";
import "@/styles/globals.css";

const _inter = Inter({ subsets: ["latin"] });

export const metadata: Metadata = {
  title: "POSENGINE - Sistema de Punto de Venta",
  description: "Sistema POS en la nube para gestionar tu negocio de forma eficiente",
  generator: "v0.app",
  icons: {
    icon: "/ico.png",
    apple: "/ico.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="es" suppressHydrationWarning>
      <body className={`${_inter.className} font-sans antialiased`}>
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
        >
          <StartupGate>{children}</StartupGate>
          <UpdaterManager />
          <Toaster position="bottom-right" richColors />
        </ThemeProvider>
      </body>
    </html>
  );
}
