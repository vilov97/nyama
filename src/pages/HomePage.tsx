import type { ReactNode } from "react";
import Navbar from "../components/Navbar";
import Hero from "../components/Hero";
import HowItWorks from "../components/HowItWorks";
import MenuPreview from "../components/MenuPreview";
import HoursAbout from "../components/HoursAbout";
import Portals from "../components/Portals";
import Footer from "../components/Footer";

/**
 * The home page itself. A rider with nothing assigned is shown this too (see
 * RiderApp), with a line under the menu bar saying why.
 */
export function HomeContent({ notice }: { notice?: ReactNode }) {
  return (
    <div className="min-h-screen bg-white font-sans text-neutral-900 antialiased">
      <Navbar />
      {notice}
      <main>
        <Hero />
        <HowItWorks />
        <MenuPreview />
        <HoursAbout />
        <Portals />
      </main>
      <Footer />
    </div>
  );
}

/** Public marketing homepage (no auth required). */
export default function HomePage() {
  return <HomeContent />;
}
