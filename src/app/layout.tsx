import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";

// Expressive outdoor-gaming display face — chunky, joyful, high craft (self-hosted for reliable builds).
const bricolage = localFont({
  src: "./fonts/BricolageGrotesque-Latin.woff2",
  variable: "--font-bricolage",
  weight: "200 800",
  display: "swap",
});

// Clean, friendly geometric UI body face.
const jakarta = localFont({
  src: "./fonts/PlusJakartaSans-Latin.woff2",
  variable: "--font-jakarta",
  weight: "200 800",
  display: "swap",
});

// Outdoor GPS / trail telemetry monospace for coordinates, bearings, distances, IDs.
const jetbrainsMono = localFont({
  src: "./fonts/JetBrainsMono-Latin.woff2",
  variable: "--font-mono",
  weight: "100 800",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Loota — Real-World AR Treasure Hunts",
  description:
    "Drop hidden coins and gift cards in the real world. Share a hunt link or QR code and watch your crew race to claim the loot in AR.",
  keywords: "treasure hunt, augmented reality, AR, outdoor game, social gaming, adventure, exploration",
  authors: [{ name: "Loota Team" }],
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#1A6DFF",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${bricolage.variable} ${jakarta.variable} ${jetbrainsMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        {/* Set the theme before first paint so dark mode does not flash white. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{document.documentElement.dataset.theme=localStorage.getItem('loota_theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')}catch(e){}`,
          }}
        />
      </head>
      <body className="antialiased">
        {children}
      </body>
    </html>
  );
}
