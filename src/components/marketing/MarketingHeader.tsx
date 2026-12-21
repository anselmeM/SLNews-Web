import Link from "next/link";
import ThemeToggle from "./ThemeToggle";

const links = [
  { href: "/features", label: "Features" },
  { href: "/faq", label: "FAQ" },
  { href: "/download", label: "Download" },
  { href: "/privacy", label: "Privacy" },
];

/** Marketing chrome: no news navigation, no app drawer. */
export default function MarketingHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-outline-variant/30 bg-surface/90 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:px-8">
        <Link
          href="/"
          className="text-lg font-black tracking-tight text-on-surface"
        >
          Salone Daily
        </Link>
        <nav className="hidden items-center gap-6 text-sm text-on-surface-variant sm:flex">
          {links.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="hover:text-on-surface"
            >
              {link.label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-2">
          <ThemeToggle />
          <details className="relative sm:hidden">
            <summary
              aria-label="Open menu"
              className="flex h-9 w-9 cursor-pointer list-none items-center justify-center rounded-full border border-outline-variant/40"
            >
              <span className="material-symbols-outlined text-xl">menu</span>
            </summary>
            <nav className="absolute right-0 top-12 w-48 rounded-2xl border border-outline-variant/30 bg-surface p-2 shadow-lg">
              {links.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  className="block rounded-xl px-3 py-2 text-sm text-on-surface-variant hover:bg-surface-container"
                >
                  {link.label}
                </Link>
              ))}
            </nav>
          </details>
          <Link
            href="/download"
            className="rounded-full bg-black px-4 py-2 text-xs font-bold text-white hover:bg-neutral-800"
          >
            Get the app
          </Link>
        </div>
      </div>
    </header>
  );
}
